package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The test binary plays bws when asked to: it knows two secrets and checks that it got the token.
func TestMain(m *testing.M) {
	if os.Getenv("FAKE_BWS") == "1" {
		if os.Getenv("BWS_ACCESS_TOKEN") != "0.device.token:x" {
			os.Exit(1)
		}
		v := map[string]string{"hmac": testKey, "read": "brain_read"}[os.Args[len(os.Args)-1]]
		json.NewEncoder(os.Stdout).Encode(map[string]string{"value": v})
		os.Exit(0)
	}
	os.Exit(m.Run())
}

const testKey = "0123456789abcdef0123456789abcdef"

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestNormRemote(t *testing.T) {
	for _, r := range []string{"git@GitHub.com:Acme/App.git", "https://github.com/Acme/App", "ssh://git@github.com:22/Acme/App.git", "https://user@github.com/Acme/App.git/"} {
		if got, err := normRemote(r); err != nil || got != "github.com/Acme/App" {
			t.Errorf("%s -> %s %v", r, got, err)
		}
	}
	if _, err := normRemote("nonsense"); err == nil {
		t.Error("accepted nonsense")
	}
}

func TestBrainURL(t *testing.T) {
	for in, want := range map[string]string{"https://Brain.example.com/": "https://brain.example.com", "https://b.example.com/mcp": "https://b.example.com", "http://127.0.0.1:8787": "http://127.0.0.1:8787"} {
		if got, err := brainURL(in); err != nil || got != want {
			t.Errorf("%s -> %s %v", in, got, err)
		}
	}
	for _, in := range []string{"http://brain.example.com", "brain.example.com", "https://u:p@b.example.com", "file:///x", "https://b.example.com/x", "http://localhost.evil.com"} {
		if got, err := brainURL(in); err == nil {
			t.Errorf("%s accepted as %s", in, got)
		}
	}
}

func TestEnvNames(t *testing.T) {
	for in, want := range map[string]string{"db-password": "DB_PASSWORD", "api.key": "API_KEY", "2fa": "_2FA", "GH_TOKEN": "GH_TOKEN", "cloudflare-token": "CLOUDFLARE_TOKEN"} {
		if got, err := envName(in); err != nil || got != want {
			t.Errorf("%s -> %s %v", in, got, err)
		}
	}
	for _, in := range []string{"PATH", "path", "Path-", "ld-preload", "NODE_OPTIONS", "node.options", "GIT_SSH_COMMAND", "https-proxy", "BASH_ENV", "PYTHONPATH", "PROMPT_COMMAND", "BRAIN_HOME",
		"GOFLAGS", "DOTNET_STARTUP_HOOKS", "PERL5OPT", "RUBYOPT", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "COMSPEC", "---", "npm_config_registry", "DOCKER_HOST", "MAKEFLAGS", "PSModulePath", "XDG_CONFIG_HOME", "_JAVA_OPTIONS", "lua-init-5-4", "erl-flags", "jruby-opts", "makefiles", "aws-pager", "psql-pager", "gh-pager", "aws-config-file", "ripgrep-config-path", "sudo-editor"} {
		if got, err := envName(in); err == nil {
			t.Errorf("%s accepted as %s", in, got)
		}
	}
}

func TestChildEnv(t *testing.T) {
	env, err := childEnv([]string{"A=1"}, []secretValue{{"db-password", "x=y\nz"}})
	if err != nil || strings.Join(env, "|") != "A=1|DB_PASSWORD=x=y\nz" {
		t.Fatal(env, err)
	}
	for _, v := range [][]secretValue{{{"a", "1"}}, {{"b-c", "1"}, {"b.c", "2"}}, {{"d", "x\x00y"}}} {
		if _, err := childEnv([]string{"a=1"}, v); err == nil || strings.Contains(err.Error(), "x\x00y") {
			t.Error(v, err)
		}
	}
}

func signed(v int, body string) rule {
	r := rule{Key: "global", Body: body, Version: v}
	r.Sig = sign([]byte(testKey), r)
	return r
}

func TestRulesAreTakenOnlyWhenGenuineAndNotOlder(t *testing.T) {
	dir := t.TempDir()
	read := func() string { b, _ := os.ReadFile(filepath.Join(dir, "rules.md")); return string(b) }
	msg, err := take(dir, []byte(testKey), []rule{signed(3, "Regeln ß\r\n")})
	must(t, err)
	if msg == "" || read() != "Regeln ß\r\n" {
		t.Fatal(msg, read())
	}
	if msg, err = take(dir, []byte(testKey), []rule{signed(3, "Regeln ß\r\n")}); msg != "" || err != nil {
		t.Fatal("unchanged rules reported:", msg, err)
	}
	forged := signed(4, "good")
	forged.Body = "evil"
	lifted := signed(3, "x")
	lifted.Version = 9
	renamed := rule{Key: "other", Body: "evil", Version: 9}
	renamed.Sig = sign([]byte(testKey), renamed)
	asGlobal := renamed
	asGlobal.Key = "global"
	otherKey := rule{Key: "global", Body: "evil", Version: 9}
	otherKey.Sig = sign([]byte(strings.Repeat("x", 32)), otherKey)
	for name, rs := range map[string][]rule{"forged": {forged}, "lifted": {lifted}, "renamed": {renamed}, "as global": {asGlobal}, "other key": {otherKey}, "older": {signed(2, "old")},
		"empty body": {signed(9, " \n")}, "none": nil, "no signature": {{Key: "global", Body: "evil", Version: 9}}} {
		if _, err := take(dir, []byte(testKey), rs); err == nil || read() != "Regeln ß\r\n" {
			t.Errorf("%s: err %v, file %q", name, err, read())
		}
	}
	// An empty key would make every signature with an empty key valid.
	empty := rule{Key: "global", Body: "evil", Version: 9}
	empty.Sig = sign(nil, empty)
	if _, err := take(dir, nil, []rule{empty}); err == nil {
		t.Error("empty key accepted")
	}
	if _, err = take(dir, []byte(testKey), []rule{signed(4, "new")}); err != nil || read() != "new" {
		t.Error(err, read())
	}
	prev, _ := os.ReadFile(filepath.Join(dir, "rules.prev.md"))
	if string(prev) != "Regeln ß\r\n" {
		t.Error("previous version not kept")
	}
	must(t, os.WriteFile(filepath.Join(dir, "accepted.json"), []byte("{"), 0o600))
	if _, err = take(dir, []byte(testKey), []rule{signed(1, "replay")}); err == nil || read() != "new" {
		t.Error("damaged counter let an old version in")
	}
}

func TestSignatureFieldsCannotBeShifted(t *testing.T) {
	a := rule{Key: "ab", Body: "c", Version: 1}
	b := rule{Key: "a", Body: "bc", Version: 1}
	if sign([]byte(testKey), a) == sign([]byte(testKey), b) {
		t.Fatal("same signature")
	}
}

func TestHookPull(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BRAIN_HOME", filepath.Join(dir, "cfg"))
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(dir, "claude"))
	t.Setenv("FAKE_BWS", "1")
	self, _ := os.Executable()
	t.Setenv("BRAIN_BWS", self)
	tok := filepath.Join(dir, "tok")
	must(t, os.WriteFile(tok, []byte("0.device.token:x\r\n"), 0o600))
	answer := func(w http.ResponseWriter) {
		json.NewEncoder(w).Encode(map[string]any{"rules": []rule{signed(1, "eins")}})
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer brain_read" {
			w.WriteHeader(401)
			return
		}
		answer(w)
	}))
	defer srv.Close()
	must(t, config{Own: srv.URL, BwsToken: tok, HmacKeyID: "hmac", RulesKeyID: "read"}.save())
	must(t, rules([]string{"pull", "--hook"}))
	file := filepath.Join(dir, "claude", "brain", "rules.md")
	read := func() string { b, _ := os.ReadFile(file); return string(b) }
	if read() != "eins" {
		t.Fatal("not stored:", read())
	}
	for name, f := range map[string]func(http.ResponseWriter){
		"error":    func(w http.ResponseWriter) { w.WriteHeader(500) },
		"html":     func(w http.ResponseWriter) { w.Write([]byte("<html>")) },
		"empty":    func(w http.ResponseWriter) { w.Write([]byte(`{"rules":[]}`)) },
		"redirect": func(w http.ResponseWriter) { w.Header().Set("Location", "http://127.0.0.1:1/"); w.WriteHeader(302) },
	} {
		answer = f
		if err := rules([]string{"pull", "--hook"}); err != nil || read() != "eins" {
			t.Error(name, err, read())
		}
		if err := rules([]string{"pull"}); err == nil {
			t.Error(name, "reported success")
		}
	}
	must(t, os.Remove(tok))
	if err := rules([]string{"pull", "--hook"}); err != nil || read() != "eins" {
		t.Error("without a token:", err)
	}
}

func TestClaudeMDBlock(t *testing.T) {
	u := "https://b.example.com"
	if got := withBlock("# Mine\r\nText\r\n", "", u); !strings.HasPrefix(got, "# Mine\r\nText\n\n"+begin) {
		t.Errorf("%q", got)
	}
	once := withBlock("# Mine\n", "", u)
	if twice := withBlock(once, "", u); twice != once {
		t.Errorf("second run changed the file:\n%s", twice)
	}
	if got := withBlock("# Mine\r\nText\r\n", "# Mine\nText\n", u); got != block(u) {
		t.Errorf("%q", got)
	}
	if got := withBlock("# Mine\nMore\n", "# Mine\n", u); !strings.Contains(got, "More") {
		t.Error("text that is not in the rules was lost")
	}
}

func TestSettingsHook(t *testing.T) {
	old := []byte(`{"model":"opus","hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"a && b"}]}],"Stop":[]},"n":9007199254740991}`)
	out, changed, err := withHook(old, `"C:/x/brain.exe" rules pull --hook`)
	must(t, err)
	for _, want := range []string{`"a && b"`, `rules pull --hook`, `"Stop"`, `"model": "opus"`} {
		if !changed || !bytes.Contains(out, []byte(want)) {
			t.Errorf("%s missing in %s", want, out)
		}
	}
	if again, changed, err := withHook(out, "x rules pull --hook"); err != nil || changed || !bytes.Equal(again, out) {
		t.Error("second run changed it")
	}
	for _, bad := range []string{"{", `{"hooks":[]}`} {
		if _, _, err := withHook([]byte(bad), "x"); err == nil {
			t.Error("accepted", bad)
		}
	}
}

func TestRulesThatWouldBreakElsewhereAreNotPushed(t *testing.T) {
	for _, bad := range []string{"a\xff", "x\n" + begin + "\n", " \n"} {
		if err := checkRules([]byte(bad)); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	must(t, checkRules([]byte("Regeln ß\r\n")))
}

func TestUnapprovedNamesOfForeignBrains(t *testing.T) {
	c := config{Own: "https://own", Allow: map[string][]string{"https://other|p": {"A_B"}}}
	v := []secretValue{{"a-b", "1"}, {"c", "2"}}
	if got, _ := unapproved(c, "https://other", "p", v); len(got) != 1 || got[0] != "C" {
		t.Error(got)
	}
	if got, _ := unapproved(c, "https://other", "q", v); len(got) != 2 {
		t.Error(got)
	}
	if got, _ := unapproved(c, "https://own", "p", v); len(got) != 0 {
		t.Error("asked for the own brain")
	}
}

func TestPrivateFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "a", "b")
	for i := range 2 {
		must(t, writePrivate(p, fmt.Appendf(nil, "%d", i)))
	}
	if b, _ := os.ReadFile(p); string(b) != "1" {
		t.Fatal(string(b))
	}
}
