package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

type rule struct {
	Key     string `json:"key"`
	Body    string `json:"body"`
	Version int    `json:"version"`
	Sig     string `json:"sig"`
}

// sign covers name, version and text, each with its length, so no field can be shifted into another.
func sign(key []byte, r rule) string {
	m := hmac.New(sha256.New, key)
	fmt.Fprintf(m, "brain-rule-v1\n%d:%s\n%d\n%d:", len(r.Key), r.Key, r.Version, len(r.Body))
	io.WriteString(m, r.Body)
	return hex.EncodeToString(m.Sum(nil))
}

func verify(key []byte, r rule) bool {
	return len(key) >= 32 && hmac.Equal([]byte(sign(key, r)), []byte(r.Sig))
}

// bws runs the Bitwarden CLI with this device's token. Its output holds values and is never printed.
func bws(c config, args ...string) ([]byte, error) {
	tok, err := os.ReadFile(c.BwsToken)
	if err != nil {
		return nil, fmt.Errorf("this device has no Bitwarden token: %w", err)
	}
	exe := os.Getenv("BRAIN_BWS")
	if exe == "" {
		if exe, err = exec.LookPath("bws"); err != nil {
			m, _ := filepath.Glob(filepath.Join(os.Getenv("LOCALAPPDATA"), "Microsoft", "WinGet", "Packages", "Bitwarden.BWS_*", "bws.exe"))
			if len(m) == 0 {
				return nil, fmt.Errorf("the Bitwarden CLI bws is not installed")
			}
			exe = m[0]
		}
	}
	a := []string{"--output", "json"}
	if c.BwsServer != "" {
		a = append(a, "--server-url", c.BwsServer)
	}
	p := exec.Command(exe, append(a, args...)...)
	p.Env = append(os.Environ(), "BWS_ACCESS_TOKEN="+strings.TrimSpace(string(tok)))
	out, err := p.Output()
	if err != nil {
		return nil, fmt.Errorf("bws %s failed (%w)", args[0], err)
	}
	return out, nil
}

func bwsValue(c config, id string) (string, error) {
	if id == "" {
		return "", fmt.Errorf("this device is not set up; run: brain setup <address>")
	}
	out, err := bws(c, "secret", "get", id)
	if err != nil {
		return "", err
	}
	var s struct{ Value string }
	if err := json.Unmarshal(out, &s); err != nil || s.Value == "" {
		return "", fmt.Errorf("bws gave no usable answer")
	}
	return s.Value, nil
}

func rulesDir() string { return filepath.Join(claudeDir(), "brain") }

type accepted struct {
	Version int `json:"version"`
}

// take stores a rule if it is genuine and not older than the last accepted one. Any doubt leaves the cached file alone.
func take(dir string, key []byte, rs []rule) (string, error) {
	var r *rule
	for i := range rs {
		if rs[i].Key == "global" {
			r = &rs[i]
		}
	}
	if r == nil || strings.TrimSpace(r.Body) == "" {
		return "", fmt.Errorf("brain has no signed rules")
	}
	if !verify(key, *r) {
		return "", fmt.Errorf("the signature of the rules is WRONG. Somebody other than you may have changed them in brain")
	}
	var a accepted
	state, file := filepath.Join(dir, "accepted.json"), filepath.Join(dir, "rules.md")
	b, err := os.ReadFile(state)
	switch {
	case err == nil:
		if err := json.Unmarshal(b, &a); err != nil {
			return "", fmt.Errorf("accepted.json is damaged: %w", err)
		}
	case !errors.Is(err, fs.ErrNotExist):
		return "", err
	}
	if r.Version < a.Version {
		return "", fmt.Errorf("brain offered OLDER rules (version %d, you have %d)", r.Version, a.Version)
	}
	old, err := os.ReadFile(file)
	if err == nil && string(old) == r.Body && r.Version == a.Version {
		return "", nil
	}
	if err == nil {
		if err := writePrivate(filepath.Join(dir, "rules.prev.md"), old); err != nil {
			return "", err
		}
	}
	// The counter first: if the second write fails, the next run repeats it, and nothing older can slip in.
	st, _ := json.Marshal(accepted{r.Version})
	if err := writePrivate(state, st); err != nil {
		return "", err
	}
	if err := writePrivate(file, []byte(r.Body)); err != nil {
		return "", err
	}
	return fmt.Sprintf("Your global rules were updated to version %d. Re-read %s now.", r.Version, file), nil
}

func fetchRules(u, key string) ([]rule, error) {
	req, err := http.NewRequest("GET", u+"/rules", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	c := *client
	c.Timeout = 5 * time.Second
	r, err := c.Do(req)
	if err != nil {
		return nil, fmt.Errorf("brain is not reachable")
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("brain answered %s", r.Status)
	}
	var v struct{ Rules []rule }
	if err := json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&v); err != nil {
		return nil, fmt.Errorf("brain gave no usable answer")
	}
	return v.Rules, nil
}

func pull() (string, error) {
	c, err := loadConfig()
	if err != nil {
		return "", err
	}
	if c.Own == "" {
		return "", fmt.Errorf("this device is not set up; run: brain setup <address>")
	}
	type res struct {
		v   string
		err error
	}
	hk, rk := make(chan res, 1), make(chan res, 1)
	get := func(id string, ch chan res) { v, err := bwsValue(c, id); ch <- res{v, err} }
	go get(c.HmacKeyID, hk)
	go get(c.RulesKeyID, rk)
	h, k := <-hk, <-rk
	for _, r := range []res{h, k} {
		if r.err != nil {
			return "", r.err
		}
	}
	rs, err := fetchRules(c.Own, k.v)
	if err != nil {
		return "", err
	}
	return take(rulesDir(), []byte(h.v), rs)
}

func rules(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: brain rules push <file> | pull")
	}
	switch args[0] {
	case "pull":
		var hook bool
		if _, err := flags(args[1:], nil, map[string]*bool{"--hook": &hook}); err != nil {
			return err
		}
		msg, err := pull()
		if hook {
			// A session must start normally whatever happens here.
			if err != nil {
				fmt.Printf("brain rules not refreshed, the cached ones stay in force: %v. Tell the user.\n", err)
			} else if msg != "" {
				fmt.Println(msg)
			}
			return nil
		}
		if err == nil && msg == "" {
			msg = "The rules are up to date."
		}
		if err == nil {
			fmt.Println(msg)
		}
		return err
	case "push":
		key := "global"
		rest, err := flags(args[1:], map[string]*string{"--key": &key}, nil)
		if err != nil || len(rest) != 1 {
			return errors.Join(err, fmt.Errorf("usage: brain rules push <file> [--key name]"))
		}
		return pushRules(rest[0], key)
	}
	return fmt.Errorf("unknown: brain rules %s", args[0])
}

// checkRules refuses a text that other devices could not verify, or that would import itself.
func checkRules(body []byte) error {
	switch {
	case !utf8.Valid(body):
		return fmt.Errorf("the file is not UTF-8")
	case strings.TrimSpace(string(body)) == "":
		return fmt.Errorf("the file is empty")
	case strings.Contains(string(body), begin):
		return fmt.Errorf("the file contains the import of the rules themselves; push the file without the brain block")
	}
	return nil
}

func pushRules(file, key string) error {
	c, err := loadConfig()
	if err != nil {
		return err
	}
	if c.Own == "" {
		return fmt.Errorf("this device is not set up; run: brain setup <address>")
	}
	body, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if err := checkRules(body); err != nil {
		return err
	}
	h, err := bwsValue(c, c.HmacKeyID)
	if err != nil {
		return err
	}
	var have struct{ Rules []rule }
	if err := api(c.Own, "GET", "/rules", nil, &have); err != nil {
		return err
	}
	r := rule{Key: key, Body: string(body), Version: 1}
	for _, x := range have.Rules {
		if x.Key == key && x.Version >= r.Version {
			r.Version = x.Version + 1
		}
	}
	if key == "global" {
		// After a restore brain may be behind this device; the counter must still rise.
		var a accepted
		if b, err := os.ReadFile(filepath.Join(rulesDir(), "accepted.json")); err == nil && json.Unmarshal(b, &a) == nil && a.Version >= r.Version {
			r.Version = a.Version + 1
		}
	}
	r.Sig = sign([]byte(h), r)
	var out struct{ Version int }
	if err := api(c.Own, "PUT", "/rules", r, &out); err != nil {
		return err
	}
	fmt.Printf("%s: version %d stored and signed (%d bytes).\n", key, out.Version, len(body))
	if key != "global" {
		return nil
	}
	msg, err := take(rulesDir(), []byte(h), []rule{r})
	if msg != "" {
		fmt.Println("This device has them as well; other devices fetch them at their next session.")
	}
	return err
}

func hooks(args []string) error {
	if len(args) != 3 || args[0] != "push" {
		return fmt.Errorf("usage: brain hooks push <name> <file>")
	}
	c, err := loadConfig()
	if err != nil {
		return err
	}
	body, err := os.ReadFile(args[2])
	if err != nil {
		return err
	}
	var out struct{ Key string }
	if err := api(c.Own, "PUT", "/hooks", map[string]string{"key": args[1], "body": string(body)}, &out); err != nil {
		return err
	}
	fmt.Println("stored:", out.Key)
	return nil
}

func export(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("usage: brain export <directory>")
	}
	c, err := loadConfig()
	if err != nil {
		return err
	}
	key, err := bwsValue(c, c.ExportKeyID)
	if err != nil {
		return err
	}
	req, err := http.NewRequest("GET", c.Own+"/export", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	r, err := (&http.Client{Timeout: 5 * time.Minute, CheckRedirect: client.CheckRedirect}).Do(req)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	var d struct {
		Tables map[string][]json.RawMessage `json:"tables"`
	}
	// An empty or broken answer must never replace a good backup.
	if r.StatusCode != http.StatusOK || json.Unmarshal(b, &d) != nil || len(d.Tables["users"]) == 0 {
		return fmt.Errorf("no usable export (%s); nothing was written", r.Status)
	}
	file := filepath.Join(args[0], "brain-"+time.Now().Format("2006-01-02")+".json")
	if err := writePrivate(file, b); err != nil {
		return err
	}
	fmt.Printf("%s (%d bytes)\n", file, len(b))
	return nil
}
