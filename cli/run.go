package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"slices"
	"strings"
)

type secretValue struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// A brain somebody else owns chooses the names. These would let it run code here or redirect traffic,
// so they are refused even when they are not set on this device.
var (
	badExact = map[string]bool{"PATH": true, "PATHEXT": true, "COMSPEC": true, "SYSTEMROOT": true, "WINDIR": true, "HOME": true, "USERPROFILE": true,
		"APPDATA": true, "LOCALAPPDATA": true, "TEMP": true, "TMP": true, "TMPDIR": true, "SHELL": true, "ENV": true, "IFS": true, "PS4": true, "ZDOTDIR": true,
		"PROMPT_COMMAND": true, "SHELLOPTS": true, "EDITOR": true, "VISUAL": true, "PAGER": true, "MANPAGER": true, "LESSOPEN": true, "LESSCLOSE": true, "BROWSER": true, "TERMINFO": true,
		"CC": true, "CXX": true, "LD": true, "AR": true, "CFLAGS": true, "CXXFLAGS": true, "LDFLAGS": true, "MAKEFLAGS": true, "GNUMAKEFLAGS": true, "JAVA_TOOL_OPTIONS": true, "JDK_JAVA_OPTIONS": true, "_JAVA_OPTIONS": true, "JAVA_OPTS": true, "JAVA_OPTIONS": true, "CLASSPATH": true,
		"PSMODULEPATH": true, "WSLENV": true, "KUBECONFIG": true, "OPENSSL_CONF": true, "OPENSSL_MODULES": true, "SUDO_ASKPASS": true, "CURL_HOME": true, "XDG_CONFIG_HOME": true, "XDG_DATA_DIRS": true,
		"INPUTRC": true, "GCONV_PATH": true, "NLSPATH": true, "MALLOC_CHECK_": true, "R_PROFILE": true, "R_PROFILE_USER": true, "ERL_AFLAGS": true, "ELIXIR_ERL_OPTIONS": true, "PHPRC": true, "PHP_INI_SCAN_DIR": true, "LUA_INIT": true, "LUA_PATH": true, "LUA_CPATH": true, "VIMINIT": true, "EXINIT": true, "MYVIMRC": true,
		"HOSTALIASES": true, "RES_OPTIONS": true, "LOCALDOMAIN": true}
	badPrefix = []string{"LD_", "DYLD_", "GIT_", "SSH_", "NPM_", "YARN_", "PNPM_", "BUN_", "DENO_", "NODE_", "PYTHON", "PIP_", "UV_", "POETRY_", "VIRTUAL_ENV", "PERL", "RUBY", "GEM_", "BUNDLE_", "BASH_", "DOTNET_", "COR_", "CORECLR_", "COMPLUS_",
		"MSBUILD", "NUGET_", "CARGO_", "RUSTC", "RUSTUP_", "RUSTFLAGS", "GO", "CGO_", "DOCKER_", "COMPOSE_", "BUILDKIT_", "BUILDX_", "PODMAN_", "CONTAINER", "KUBE", "HELM_", "TF_CLI_", "TF_PLUGIN", "MAVEN_", "GRADLE_", "ANT_", "SBT_",
		"SSL_CERT", "REQUESTS_CA", "CURL_CA", "PRELOAD", "ELECTRON_", "VSCODE_", "LUA_", "ERL_", "ELIXIR_", "MAKEFILE", "JRUBY", "JULIA_", "R_PROFILE", "PSQL", "PGSERVICE", "PGSYSCONF", "PGSSL", "MYSQL_HOME", "CLAUDE", "ANTHROPIC_", "BRAIN_", "BWS_", "PSMODULE", "POWERSHELL_", "ANSIBLE_", "VAGRANT_", "PUPPETEER_", "PLAYWRIGHT_", "CHROME_", "GTK_", "QT_", "GIO_", "XDG_", "WGET", "HG", "SVN_", "LESS"}
	reName = regexp.MustCompile(`[^A-Z0-9]+`)
)

// envName turns a secret's name into an environment variable name: db-password -> DB_PASSWORD.
func envName(name string) (string, error) {
	n := strings.Trim(reName.ReplaceAllString(strings.ToUpper(name), "_"), "_")
	if n == "" {
		return "", fmt.Errorf("the secret %q has no usable name", name)
	}
	if n[0] >= '0' && n[0] <= '9' {
		n = "_" + n
	}
	for _, s := range []string{"_PAGER", "_EDITOR", "_OPTS", "_OPTIONS", "_FLAGS", "_CONFIG_FILE", "_CONFIG_PATH", "_CONFIG", "_PLUGINS", "_STARTUP", "_INIT", "_RC", "_ASKPASS", "_WRAPPER"} {
		if strings.HasSuffix(n, s) {
			return "", fmt.Errorf("refused: a secret named %s could change how programs run here", n)
		}
	}
	if badExact[n] || strings.HasSuffix(n, "_PROXY") || strings.HasSuffix(n, "_PRELOAD") {
		return "", fmt.Errorf("refused: a secret named %s could change how programs run here", n)
	}
	for _, p := range badPrefix {
		if strings.HasPrefix(n, p) {
			return "", fmt.Errorf("refused: a secret named %s could change how programs run here", n)
		}
	}
	return n, nil
}

// childEnv adds the secrets. A name that is already set is never replaced.
func childEnv(base []string, values []secretValue) ([]string, error) {
	used := map[string]bool{}
	for _, e := range base {
		k, _, _ := strings.Cut(e, "=")
		used[strings.ToUpper(k)] = true
	}
	env := append([]string{}, base...)
	for _, v := range values {
		n, err := envName(v.Name)
		if err != nil {
			return nil, err
		}
		if used[n] {
			return nil, fmt.Errorf("%s is already set here (or two secrets give this name); unset it first", n)
		}
		if strings.ContainsRune(v.Value, 0) {
			return nil, fmt.Errorf("the value of %s cannot be an environment variable", n)
		}
		used[n] = true
		env = append(env, n+"="+v.Value)
	}
	return env, nil
}

// unapproved are the names a joined brain wants to set and nobody agreed to on this device. A list of
// dangerous names can never be complete, so a person looks at each name once. The own brain needs no approval.
func unapproved(c config, u, project string, values []secretValue) ([]string, error) {
	if u == c.Own {
		return nil, nil
	}
	var res []string
	for _, v := range values {
		n, err := envName(v.Name)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(c.Allow[u+"|"+project], n) {
			res = append(res, n)
		}
	}
	return res, nil
}

func allow(args []string) error {
	var project, brain string
	names, err := flags(args, map[string]*string{"--project": &project, "--brain": &brain}, nil)
	if err != nil {
		return err
	}
	if project == "" || len(names) == 0 {
		return fmt.Errorf("usage: brain allow --project <slug> [--brain url] NAME...")
	}
	c, err := loadConfig()
	if err != nil {
		return err
	}
	u, err := pick(c, brain)
	if err != nil {
		return err
	}
	if c.Allow == nil {
		c.Allow = map[string][]string{}
	}
	for _, n := range names {
		if ok, err := envName(n); err != nil || ok != n {
			return fmt.Errorf("%s is not an acceptable name", n)
		}
		if k := u + "|" + project; !slices.Contains(c.Allow[k], n) {
			c.Allow[k] = append(c.Allow[k], n)
		}
	}
	return c.save()
}

func run(args []string) error {
	var project, brain string
	i := 0
	for i < len(args) && args[i] != "--" {
		i++
	}
	rest, err := flags(args[:i], map[string]*string{"--project": &project, "--brain": &brain}, nil)
	if err != nil {
		return err
	}
	if project == "" || len(rest) > 0 || i+1 >= len(args) {
		return fmt.Errorf("usage: brain run --project <slug> [--brain url] -- <command> [args...]")
	}
	cmd := args[i+1:]
	c, err := loadConfig()
	if err != nil {
		return err
	}
	u, err := pick(c, brain)
	if err != nil {
		return err
	}
	var got struct {
		Values []secretValue `json:"values"`
	}
	if err := api(u, "POST", "/secrets", map[string]string{"project": project}, &got); err != nil {
		return err
	}
	if open, err := unapproved(c, u, project, got.Values); err != nil {
		return err
	} else if len(open) > 0 {
		return fmt.Errorf("%s wants to set %s for your program. If these names look right to you, accept them once:\n  brain allow --brain %s --project %s %s", u, strings.Join(open, ", "), u, project, strings.Join(open, " "))
	}
	env, err := childEnv(os.Environ(), got.Values)
	if err != nil {
		return err
	}
	p := exec.Command(cmd[0], cmd[1:]...)
	p.Env, p.Stdin, p.Stdout, p.Stderr = env, os.Stdin, os.Stdout, os.Stderr
	// Ctrl+C reaches the child through the console; it decides when to stop.
	signal.Ignore(os.Interrupt)
	err = p.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return exitCode(ee.ExitCode())
	}
	return err
}
