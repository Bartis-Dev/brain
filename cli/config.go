package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

// config is not secret. Tokens live in their own files.
type config struct {
	Own  string            `json:"own,omitempty"`  // the brain this person owns
	Pins map[string]string `json:"pins,omitempty"` // normalised git remote -> brain url
	// "<brain>|<project>" -> variable names this person agreed to receive from somebody else's brain
	Allow       map[string][]string `json:"allow,omitempty"`
	BwsToken    string              `json:"bws_token_file,omitempty"`
	BwsServer   string              `json:"bws_server,omitempty"`
	RulesKeyID  string              `json:"rules_key_id,omitempty"` // Bitwarden id of the rules-read key
	HmacKeyID   string              `json:"hmac_key_id,omitempty"`  // Bitwarden id of the signing key
	ExportKeyID string              `json:"export_key_id,omitempty"`
}

func home() string {
	if h := os.Getenv("BRAIN_HOME"); h != "" {
		return h
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return "."
	}
	return filepath.Join(h, ".config", "brain")
}

func claudeDir() string {
	if h := os.Getenv("CLAUDE_CONFIG_DIR"); h != "" {
		return h
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return ".claude"
	}
	return filepath.Join(h, ".claude")
}

func loadConfig() (config, error) {
	c := config{Pins: map[string]string{}}
	b, err := os.ReadFile(filepath.Join(home(), "config.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("config.json: %w", err)
	}
	if c.Pins == nil {
		c.Pins = map[string]string{}
	}
	return c, nil
}

func (c config) save() error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writePrivate(filepath.Join(home(), "config.json"), b)
}

// writePrivate replaces a file in one step; only the current user (and SYSTEM) can read it.
func writePrivate(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if runtime.GOOS == "windows" {
		// Before any byte is written. os.CreateTemp's 0600 means nothing on Windows.
		if out, err := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "icacls.exe"), f.Name(),
			"/inheritance:r", "/grant:r", os.Getenv("USERDOMAIN")+`\`+os.Getenv("USERNAME")+":F", "/grant:r", "*S-1-5-18:F").CombinedOutput(); err != nil {
			f.Close()
			return fmt.Errorf("protecting %s: %w: %s", path, err, strings.TrimSpace(string(out)))
		}
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// brainURL accepts https, or http on this device for development.
func brainURL(s string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(s), "/"))
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("%q is not the address of a brain", s)
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "127.0.0.1") {
		return "", fmt.Errorf("a brain needs https")
	}
	if u.Path != "" && u.Path != "/mcp" {
		return "", fmt.Errorf("give only the address, like https://brain.example.com")
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

var (
	reScheme = regexp.MustCompile(`(?i)^[a-z+]+://`)
	reUser   = regexp.MustCompile(`^[^@/]+@`)
	reGit    = regexp.MustCompile(`(?i)\.git$`)
	rePort   = regexp.MustCompile(`^([^/:]+):\d+/`)
	reRemote = regexp.MustCompile(`^([^/:]+)[:/]+(.+)$`)
)

// normRemote gives host/path for every spelling of the same remote. Same rules as the server.
func normRemote(r string) (string, error) {
	s := reUser.ReplaceAllString(reScheme.ReplaceAllString(strings.TrimSpace(r), ""), "")
	s = reGit.ReplaceAllString(strings.TrimRight(s, "/"), "")
	m := reRemote.FindStringSubmatch(rePort.ReplaceAllString(s, "$1/"))
	if m == nil {
		return "", fmt.Errorf("%q is not a git remote", r)
	}
	return strings.ToLower(m[1]) + "/" + m[2], nil
}

// remotes of the repository in the current directory, normalised.
func remotes() []string {
	out, err := exec.Command("git", "config", "--get-regexp", `^remote\..*\.url$`).Output()
	if err != nil {
		return nil
	}
	var res []string
	for _, l := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if _, u, ok := strings.Cut(strings.TrimSpace(l), " "); ok {
			if n, err := normRemote(u); err == nil {
				res = append(res, n)
			}
		}
	}
	return res
}

// pick decides which brain a command talks to: asked for, pinned for this repository, or the only one.
func pick(c config, asked string) (string, error) {
	if asked != "" {
		return brainURL(asked)
	}
	found := map[string]bool{}
	for _, r := range remotes() {
		if u := c.Pins[r]; u != "" {
			found[u] = true
		}
	}
	if len(found) == 0 {
		for _, u := range loggedIn() {
			found[u] = true
		}
	}
	var urls []string
	for u := range found {
		urls = append(urls, u)
	}
	sort.Strings(urls)
	switch len(urls) {
	case 0:
		return "", fmt.Errorf("not signed in; run: brain login <address>")
	case 1:
		return urls[0], nil
	}
	return "", fmt.Errorf("several brains are possible here (%s); use --brain, or run brain pin in this repository", strings.Join(urls, ", "))
}

func pin(args []string) error {
	var brain string
	var list, remove bool
	if _, err := flags(args, map[string]*string{"--brain": &brain}, map[string]*bool{"--list": &list, "--remove": &remove}); err != nil {
		return err
	}
	c, err := loadConfig()
	if err != nil {
		return err
	}
	if list {
		for r, u := range c.Pins {
			fmt.Printf("%s -> %s\n", r, u)
		}
		return nil
	}
	rs := remotes()
	if len(rs) == 0 {
		return fmt.Errorf("this folder has no git remote")
	}
	if remove {
		for _, r := range rs {
			delete(c.Pins, r)
		}
	} else {
		u, err := pick(config{}, brain)
		if err != nil {
			return err
		}
		for _, r := range rs {
			c.Pins[r] = u
			fmt.Printf("%s -> %s\n", r, u)
		}
	}
	return c.save()
}
