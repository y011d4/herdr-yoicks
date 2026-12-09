package fsx

import "testing"

func TestObjectKeepsWhatItDoesNotTouch(t *testing.T) {
	const src = `{"b": 1, "a": {"y": [1, 2], "x": "é<>"}, "c": null, "b": 2}`
	obj, err := ParseObject([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	// a key written twice: its last value, at its first place
	if got, _ := obj.MarshalJSON(); string(got) != `{"b":2,"a":{"y": [1, 2], "x": "é<>"},"c":null}` {
		t.Errorf("as read: %s", got)
	}
	if v, ok := obj.Get("a"); !ok || string(v) != `{"y": [1, 2], "x": "é<>"}` {
		t.Errorf("a value as written: %s %v", v, ok)
	}
	if _, ok := obj.Get("nope"); ok {
		t.Error("a key not there")
	}
	obj.Set("a", "new")
	obj.Set("d", []string{"<"})
	obj.Del("c")
	obj.Del("nope")
	if got, _ := obj.MarshalJSON(); string(got) != `{"b":2,"a":"new","d":["<"]}` {
		t.Errorf("edited: %s", got)
	}
	for _, bad := range []string{``, `null`, `[]`, `"x"`, `{"a": 1`, `{"a": 1} {"b": 2}`, `{"a": 1} x`} {
		if _, err := ParseObject([]byte(bad)); err == nil {
			t.Errorf("%q parsed", bad)
		}
	}
}
