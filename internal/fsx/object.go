package fsx

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Object is a JSON object with its members in the order they were written, each value kept as written: a file edited
// through it keeps what the edit doesn't name where it was.
type Object []Member

type Member struct {
	Key   string
	Value json.RawMessage
}

// ParseObject reads a JSON object (not null, not another value). A key written twice keeps its last value at its first
// place, as a JSON parser reads it.
func ParseObject(raw []byte) (Object, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil {
		return nil, err
	} else if t != json.Delim('{') {
		return nil, errors.New("not a JSON object")
	}
	obj := Object{}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return nil, err
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, err
		}
		obj.SetRaw(t.(string), value)
	}
	if _, err := dec.Token(); err != nil { // the closing brace
		return nil, err
	}
	if dec.More() {
		return nil, errors.New("more than one JSON value")
	}
	return obj, nil
}

func (o Object) Get(key string) (json.RawMessage, bool) {
	for _, m := range o {
		if m.Key == key {
			return m.Value, true
		}
	}
	return nil, false
}

// GetObject is key's value read as an object, to edit and set back: an empty one when key is absent or its value is
// no JSON object.
func (o Object) GetObject(key string) Object {
	if raw, ok := o.Get(key); ok {
		if obj, err := ParseObject(raw); err == nil {
			return obj
		}
	}
	return Object{}
}

func (o *Object) SetRaw(key string, value json.RawMessage) {
	for i := range *o {
		if (*o)[i].Key == key {
			(*o)[i].Value = value
			return
		}
	}
	*o = append(*o, Member{key, value})
}

// Set gives key the value v, where it stands or, new, at the end.
func (o *Object) Set(key string, v any) {
	raw, _ := model.MarshalRaw(v)
	o.SetRaw(key, raw)
}

func (o *Object) Del(key string) {
	*o = slices.DeleteFunc(*o, func(m Member) bool { return m.Key == key })
}

func (o Object) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, m := range o {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := model.MarshalRaw(m.Key)
		b.Write(key)
		b.WriteByte(':')
		b.Write(m.Value)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}
