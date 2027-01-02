package app

// A headless orchestrator's questions: its AskUserQuestion (through approve, its permission
// tool, or over stdio) becomes the Desk's pending question, answered, refused as Chat about this,
// or put off (deferred), its answer then going as the user's message. A use of one of the Desk's
// own tools (desk.json's tools) that Claude Code asks permission for is such a question too, of
// two options (permissionQuestion), which can't be put off.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/activity"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

const (
	askReachWait = 10 * time.Second // how soon an AskUserQuestion in the stream must reach approve
	// how long a question may be open before a wake-up waiting behind it puts it off (Defer): the
	// user is at it for a moment, or away, where its orchestrator would stand still for hours
	deferAfter = time.Minute
	// how long a permissionQuestion may be (bytes): its answer, which names it, must fit a request (httpapi.BodyLimit, a
	// quote or a line break taking two there), and every State has it
	maxPermission = 30 * 1024
)

// hlPending is a question waiting for the user (AskUserQuestion, or a permission), answered once.
type hlPending struct {
	id         string
	toolUse    string // its AskUserQuestion's tool_use id, or the use's it asks permission for
	questions  []model.AskQuestion
	input      map[string]any
	permission bool                // it asks for a use of one of the Desk's own tools (permissionQuestion)
	at         time.Time           // when it was asked (the runner's clock)
	reply      chan map[string]any // the permission decision (buffered: the asker may be gone)
}

var errQuestionPending = &model.LifecycleError{Status: 409, Code: "question_pending", Message: "a question waits for its answer: answer it, or send naming it (Chat about this)"}

// asking is whether a question holds what is written to a child now: the pending one (p), unless it is the one
// named (question), or one on its way (asks: the stream's AskUserQuestions by tool_use id, false until one reaches
// approve: no one has seen it to name it).
func asking(p *hlPending, asks map[string]bool, question string) bool {
	named := p != nil && p.id == question
	waits := p != nil && !named
	for _, reached := range asks {
		waits = waits || !reached && !named
	}
	return waits
}

type approveIn struct {
	ToolName  string         `json:"tool_name"`
	Input     map[string]any `json:"input"`
	ToolUseID string         `json:"tool_use_id"`
}

// asked is p in the activity log: a permission by its tool and the start of its input, which may be long.
func (p *hlPending) asked() string {
	if p.permission {
		return model.Clip(p.questions[0].Header+": "+askedText(p.questions), 200)
	}
	return askedText(p.questions)
}

// approve is the child's --permission-prompt-tool: AskUserQuestion waits for the Desk's
// answer, held open with progress notifications, and so does a use of one of the Desk's own tools;
// anything else is denied unasked.
func (r *headlessRunner) approve(ctx context.Context, req *mcp.CallToolRequest, in approveIn) (*mcp.CallToolResult, any, error) {
	permission := in.ToolName != "AskUserQuestion"
	if permission && !slices.Contains(r.def.Tools, in.ToolName) {
		r.log("approve %s: denied", in.ToolName)
		return textResult(`{"behavior":"deny","message":"yoicks allows no tool but its own"}`, false), nil, nil
	}
	input := in.Input
	if permission {
		asked := permissionQuestion(in.Input)
		if len(asked) > maxPermission { // never cut: what the user doesn't see they can't judge
			r.log("approve %s: denied (%d bytes to read)", in.ToolName, len(asked))
			return textResult(`{"behavior":"deny","message":"This is too long for the user to read before it runs (over 30 KB): do it in smaller steps"}`, false), nil, nil
		}
		input = permissionInput(in.ToolName, asked)
	}
	if r.approveHook != nil {
		r.approveHook()
	}
	if len(r.def.Tools) > 0 { // tools may run side by side: one asks at a time, or the second would take the first's place
		r.mu.Lock()
		r.inTurn[in.ToolUseID] = true
		if !permission { // it has reached the Desk (watchAsk), if only to wait its turn
			r.asks[in.ToolUseID] = true
		}
		r.mu.Unlock()
		defer func() {
			r.mu.Lock()
			delete(r.inTurn, in.ToolUseID)
			r.mu.Unlock()
		}()
		asked := r.keepAlive(ctx, req, "waiting for the user")
		select {
		case r.turn <- struct{}{}:
			asked()
			defer func() { <-r.turn }()
		case <-ctx.Done():
			asked()
			return nil, nil, ctx.Err()
		}
	}
	p := r.ask(input, in.ToolUseID, epochOf(ctx), permission)
	if p == nil {
		return textResult(`{"behavior":"deny","message":"this orchestrator's session has ended"}`, false), nil, nil
	}
	defer r.dropQuestion(p)
	for n := 1.0; ; n++ {
		select {
		case res := <-p.reply:
			if permission {
				res = permissionAnswer(res, p.questions[0].Question, in.Input)
			}
			if r.approveHook != nil {
				r.approveHook()
			}
			b, _ := json.Marshal(res)
			return textResult(string(b), false), nil, nil
		case <-ctx.Done(): // the call was cancelled (an interrupt) or its session ended
			return nil, nil, ctx.Err()
		case <-r.clock.After(approveProgress):
			if token := req.Params.GetProgressToken(); token != nil {
				req.Session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{ProgressToken: token, Progress: n, Message: "waiting for the user"})
			}
		}
	}
}

// The two options of a permissionQuestion.
const allowTool, denyTool = "Run it", "Don't run it"

// permissionQuestion is what a use of one of the Desk's own tools asks the user: all of its input, nothing left out. A
// command is its own words, each line break of its own marked ↵ (one without is the screen's, of a long
// line), then the rest as JSON, after a ↳. No input can have either mark (spelled).
func permissionQuestion(input map[string]any) string {
	rest := maps.Clone(input)
	what, isCommand := input["command"].(string)
	if isCommand {
		delete(rest, "command")
		what = strings.ReplaceAll(spelled(what), "\n", "↵\n")
		if len(rest) == 0 {
			return what
		}
		what += "\n\n"
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	enc.Encode(rest)
	return what + "↳ " + spelled(strings.TrimSuffix(b.String(), "\n"))
}

// permissionInput is question (permissionQuestion's) on a use of tool, as an AskUserQuestion's input.
func permissionInput(tool, question string) map[string]any {
	option := func(label string) any { return map[string]any{"label": label, "description": ""} }
	return map[string]any{"questions": []any{map[string]any{"question": question, "header": tool, "multiSelect": false,
		"options": []any{option(allowTool), option(denyTool)}}}}
}

// turnArrows is the arrows that turn: permissionQuestion's marks, ↵ and ↳, and what could be taken for one.
var turnArrows = &unicode.RangeTable{
	R16: []unicode.Range16{{0x21a9, 0x21b7, 1}, {0x23ce, 0x23ce, 1}, {0x2934, 0x2937, 1}, {0x2b0e, 0x2b11, 1}, {0x2b8c, 0x2b91, 1}, {0x2ba0, 0x2bb7, 1}},
	R32: []unicode.Range32{{0x1f8b0, 0x1f8b1, 1}},
}

// hidden is what a screen shows nothing of, or reorders the rest by (a right-to-left override, say), or shows as a plain
// space, a line break or a mark of permissionQuestion's without being one.
func hidden(c rune) bool {
	return !unicode.IsGraphic(c) && c != '\n' && c != '\t' || strings.ContainsRune("\u2800\ufffc\U00016fe4", c) ||
		unicode.In(c, unicode.Variation_Selector, unicode.Other_Default_Ignorable_Code_Point, turnArrows) ||
		unicode.Is(unicode.Zs, c) && c != ' ' && c != '\u3000' // (the full-width space is Japanese text's, and wide)
}

// gapRE is the spaces inside a line, with the character before them: not its indent.
var gapRE = regexp.MustCompile(`[^ \t\x{3000}\n][ \t\x{3000}]+`)

// longGap is how wide (in spaces) a gap may be to be shown as it is: columns lined up are, one that takes the rest to the
// screen's next line isn't.
const longGap = 20

// counted is a gapRE match, a long gap in it written as its characters' codes and how many: `\u{20×300}`.
func counted(m string) string {
	_, n := utf8.DecodeRuneInString(m)
	gap := m[n:]
	// a tab is up to 8 spaces wide, a full-width space about 4
	if utf8.RuneCountInString(gap)+7*strings.Count(gap, "\t")+3*strings.Count(gap, "\u3000") < longGap {
		return m
	}
	var b strings.Builder
	b.WriteString(m[:n])
	for gap != "" {
		c, size := utf8.DecodeRuneInString(gap)
		rest := strings.TrimLeft(gap, string(c))
		fmt.Fprintf(&b, `\u{%x×%d}`, c, (len(gap)-len(rest))/size)
		gap = rest
	}
	return b.String()
}

// spelled is s with what is hidden written as its code, and a long gap counted, so that what is read is what runs.
func spelled(s string) string {
	s = gapRE.ReplaceAllStringFunc(s, counted)
	var b strings.Builder
	for _, c := range s {
		if hidden(c) {
			fmt.Fprintf(&b, `\u{%x}`, c)
		} else {
			b.WriteRune(c)
		}
	}
	return b.String()
}

// permissionAnswer is the decision the reply (res) to a permissionQuestion (question its words) makes of its use: allowed,
// input as it was asked, only by its option; anything typed instead is why not.
func permissionAnswer(res map[string]any, question string, input map[string]any) map[string]any {
	if res["behavior"] != "allow" {
		return res
	}
	in, _ := res["updatedInput"].(map[string]any)
	answers, _ := in["answers"].(map[string]any)
	switch a, _ := answers[question].(string); a {
	case allowTool:
		return map[string]any{"behavior": "allow", "updatedInput": input}
	case denyTool, "":
		return map[string]any{"behavior": "deny", "message": "The user did not allow this. Don't try it again: ask them what they want instead."}
	default:
		return map[string]any{"behavior": "deny", "message": "The user did not allow this, and says: " + a}
	}
}

// canUse answers a permission request that came over stdio as approve would: AskUserQuestion
// waits for the Desk's answer, anything else is denied (a Desk's own tools too: they ask through approve).
func (r *headlessRunner) canUse(c *hlChild, cu *hlCanUse, epoch int) {
	reply := func(res map[string]any) {
		c.write(controlResponse(cu.RequestID, map[string]any{"subtype": "success", "response": res}))
	}
	if cu.Tool != "AskUserQuestion" {
		reply(map[string]any{"behavior": "deny", "message": "yoicks allows no tool but its own"})
		return
	}
	p := r.ask(cu.Input, cu.ToolUseID, epoch, false)
	if p == nil {
		reply(map[string]any{"behavior": "deny", "message": "this orchestrator's session has ended"})
		return
	}
	go func() { reply(<-p.reply) }() // every pending question gets its reply (answer, deny, the child's end)
}

// ask makes input (AskUserQuestion's, or a permissionQuestion; tool use toolUseID) the pending question: it is blocked
// until answered. The same step notes that it reached the permission route (see watchAsk), so
// no one sees it pending and still on its way. nil, the pending one untouched: the asking
// child (epoch) has been replaced since or has ended (its call read late), or the call ended while it waited its turn
// (inTurn).
func (r *headlessRunner) ask(input map[string]any, toolUseID string, epoch int, permission bool) *hlPending {
	b, _ := json.Marshal(input)
	p := &hlPending{id: newUUID()[:8], toolUse: toolUseID, questions: transcript.AskQuestions(string(b)), input: input, permission: permission, at: r.clock.Now(), reply: make(chan map[string]any, 1)}
	r.mu.Lock()
	if live, queued := r.inTurn[toolUseID]; r.epoch != epoch || r.child == nil || r.child.failed || queued && !live {
		r.mu.Unlock()
		return nil
	}
	if old := r.pending; old != nil {
		old.reply <- map[string]any{"behavior": "deny", "message": "another question came"}
	}
	r.pending = p
	if !permission { // (never in asks: the stream's AskUserQuestions alone are)
		r.asks[toolUseID] = true
	}
	from := r.model.Status
	r.model.Status = "blocked"
	r.mu.Unlock()
	r.activity.Add(r.def.Name, activity.Event{Kind: "question_asked", Text: p.asked(), ToolUse: model.Strp(toolUseID)})
	r.log("question %s pending", p.id)
	r.onChange() // the State with the question first: the web's notification of the status has its words from there
	r.statusChanged(from, "blocked")
	return p
}

// watchAsk: an AskUserQuestion in the stream must reach approve within askReachWait, else
// the Desk would never show it.
func (r *headlessRunner) watchAsk(toolUseID string) {
	r.mu.Lock()
	if _, seen := r.asks[toolUseID]; !seen {
		r.asks[toolUseID] = false
	}
	r.mu.Unlock()
	r.clock.AfterFunc(askReachWait, func() {
		defer r.recoverAt("the question check")
		r.mu.Lock()
		alert := func() {}
		if reached, ours := r.asks[toolUseID]; ours && !reached && r.child != nil { // (gone: its child ended, release)
			alert = r.warn("question_route", "a question (AskUserQuestion) never reached the Desk: interrupt and ask again")
		}
		delete(r.asks, toolUseID)
		r.mu.Unlock()
		alert()
		r.onChange()
	})
}

// dropQuestion clears p when it is still the pending one (its call ended unanswered).
func (r *headlessRunner) dropQuestion(p *hlPending) {
	r.mu.Lock()
	dropped := r.pending == p
	if dropped {
		r.pending = nil
		if r.model.Status == "blocked" {
			r.model.Status = "working"
		}
	}
	r.mu.Unlock()
	if dropped {
		r.onChange()
	}
}

// endTurns: those waiting for their turn to ask (approve) ask nothing any more, as their calls ended; r.mu held.
func (r *headlessRunner) endTurns() {
	for id := range r.inTurn {
		r.inTurn[id] = false
	}
}

// denyPending ends the pending question unanswered; r.mu held.
func (r *headlessRunner) denyPending(why string) {
	if p := r.pending; p != nil {
		r.pending = nil
		p.reply <- map[string]any{"behavior": "deny", "message": why}
	}
}

var errStaleQuestion = &model.LifecycleError{Status: 409, Code: "stale_question", Message: "that question isn't the one pending"}

// Answer answers the pending question id: answers (question → label(s), a multiSelect's
// joined by ", ") allows it, deny refuses it with that message. Answers to one put off go as a
// message (answerDeferred). A stale id is a 409.
func (r *headlessRunner) Answer(id string, answers map[string]any, deny string) error {
	r.mu.Lock()
	p := r.pending
	if p == nil || p.id != id {
		r.mu.Unlock()
		if answers != nil {
			return r.answerDeferred(id, answers)
		}
		return errStaleQuestion
	}
	r.pending = nil
	r.model.Status = "working"
	r.mu.Unlock()
	if answers == nil {
		p.reply <- map[string]any{"behavior": "deny", "message": deny}
	} else {
		in := map[string]any{}
		for k, v := range p.input {
			in[k] = v
		}
		in["answers"] = answers
		p.reply <- map[string]any{"behavior": "allow", "updatedInput": in}
		r.undefer(p.questions)
		r.activity.Add(r.def.Name, activity.Event{Kind: "question_answered", Text: p.asked(), Detail: model.Strp(answersText(p.questions, answers)), ToolUse: model.Strp(p.toolUse)})
	}
	r.log("question %s answered", id)
	r.onChange()
	return nil
}

// Chat refuses the pending question id as Claude Code's "Chat about this" does, with its message:
// the questions and the answers given so far (answers: maybe some, maybe none), so the model asks
// what the user would like to clarify. A stale id is a 409.
func (r *headlessRunner) Chat(id string, answers map[string]any) error {
	var questions []model.AskQuestion
	permission := false
	r.mu.Lock()
	if p := r.pending; p != nil && p.id == id {
		questions, permission = p.questions, p.permission
	}
	r.mu.Unlock()
	deny := clarify(questions, answers)
	if permission {
		deny = "The user did not allow this, and writes about it instead: read their message before you try it again."
	}
	return r.Answer(id, nil, deny)
}

// clarify is Claude Code 2.1.322's "Chat about this" refusal, word for word (its TUI's).
func clarify(questions []model.AskQuestion, answers map[string]any) string {
	var b strings.Builder
	b.WriteString("The user wants to clarify these questions.\n" +
		"    This means they may have additional information, context or questions for you.\n" +
		"    Take their response into account and then reformulate the questions if appropriate.\n" +
		"    Start by asking them what they would like to clarify.\n" +
		"    Questions asked:")
	for _, q := range questions {
		b.WriteString("\n- \"" + q.Question + "\"\n")
		if a, _ := answers[q.Question].(string); a != "" {
			b.WriteString("  Answer: " + a)
		} else {
			b.WriteString("  (No answer provided)")
		}
	}
	return b.String()
}

// deferredMessage is what a question put off answers its AskUserQuestion with (a refusal, as far
// as Claude Code goes). It says by itself what to do: rules.md says the same, but this is what its
// orchestrator reads at that point of a long session. The web tells such a result by its first
// words (transcript.ts).
const deferredMessage = "This question is deferred: the user hasn't answered it yet (they put it off, or news for you waited behind it). " +
	"It is neither an answer nor a refusal. yoicks keeps the question on their Desk, and their answer will come later as a message starting with `> Question:`. " +
	"Until then don't ask it again, don't assume an answer and don't wait for it: go on with whatever doesn't depend on it, " +
	"tell the user in one line what waits on their answer, and end your turn."

// undeferred is deferred without the ones asking exactly questions (wording and options), in place: asked again
// against its rules and answered this time, that decision is made (undefer); put off again, it is kept once, as the one
// whose panel is open (deferLocked).
func undeferred(deferred []model.HeadlessPending, questions []model.AskQuestion) []model.HeadlessPending {
	return slices.DeleteFunc(deferred, func(d model.HeadlessPending) bool { return reflect.DeepEqual(d.Questions, questions) })
}

// undefer drops the ones put off that ask exactly questions, now answered. Only then: asked again and interrupted, the
// one kept stays.
func (r *headlessRunner) undefer(questions []model.AskQuestion) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.deferred)
	if r.deferred = undeferred(r.deferred, questions); len(r.deferred) != n {
		r.persist()
	}
}

// Defer puts the pending question id off (the Desk's Answer later): its turn goes on without the
// answer, and the question stays on the Desk (deferred) to be answered when the user will. One
// put off already (by a wake-up, as the user reached for it) is as asked. A stale id is a 409, and so is a permission:
// put off, its turn would go on without the use, and the answer come to nothing.
func (r *headlessRunner) Defer(id string) error {
	r.mu.Lock()
	p := r.pending
	if p == nil || p.id != id {
		done := slices.ContainsFunc(r.deferred, func(d model.HeadlessPending) bool { return d.ID == id })
		r.mu.Unlock()
		if done {
			return nil
		}
		return errStaleQuestion
	}
	if p.permission {
		r.mu.Unlock()
		return &model.LifecycleError{Status: 409, Code: "not_deferrable", Message: "it asks to run a tool: allow it or not, it can't wait for later"}
	}
	r.deferLocked(p)
	r.mu.Unlock()
	r.log("question %s deferred", id)
	r.onChange()
	return nil
}

// deferLocked puts the pending question p off; r.mu held, the caller tells the change.
func (r *headlessRunner) deferLocked(p *hlPending) {
	r.pending = nil
	r.model.Status = "working"
	r.deferred = append(undeferred(r.deferred, p.questions), model.HeadlessPending{ID: p.id, Questions: p.questions})
	r.persist()
	r.activity.Add(r.def.Name, activity.Event{Kind: "question_deferred", Text: askedText(p.questions), ToolUse: model.Strp(p.toolUse)})
	p.reply <- map[string]any{"behavior": "deny", "message": deferredMessage}
}

// answerDeferred answers question id, put off earlier: its turn is long over, so the answers go
// as the user's message, each under its question quoted (deferredAnswer), refused as a send is
// (no child; another question open or on its way, which Claude Code would hold it behind,
// unseen). The question stays, shown and saved, until that message is written (a bridge ending
// mid-write shows it again, never loses it), and is written to the child it was asked from: a
// second answer or a dismissal meanwhile is a 409, and a Clear meanwhile gets neither the message
// nor the question back.
func (r *headlessRunner) answerDeferred(id string, answers map[string]any) error {
	is := func(d model.HeadlessPending) bool { return d.ID == id }
	r.mu.Lock()
	i := slices.IndexFunc(r.deferred, is)
	if i < 0 || r.answering[id] {
		r.mu.Unlock()
		return errStaleQuestion
	}
	text := deferredAnswer(r.deferred[i].Questions, answers)
	asked := r.deferred[i].Questions
	c, err := r.running()
	switch {
	case text == "":
		err = &model.LifecycleError{Status: 400, Code: "invalid_params", Message: "answers names none of its questions"}
	case err == nil && asking(r.pending, r.asks, ""):
		err = errQuestionPending
	}
	if err != nil {
		r.mu.Unlock()
		return err
	}
	sid := r.sessionID
	r.answering[id] = true
	r.mu.Unlock()
	err = r.writeTo(c, text, &model.SentMessage{Text: text}, nil) // the user's message, as a send's: an interrupt gives it back
	r.mu.Lock()
	delete(r.answering, id)
	if err == nil && r.sessionID == sid {
		r.deferred = slices.DeleteFunc(r.deferred, is)
		r.persist()
	}
	r.mu.Unlock()
	if err == nil {
		r.log("deferred question %s answered", id)
		r.activity.Add(r.def.Name, activity.Event{Kind: "question_answered", Text: askedText(asked), Detail: model.Strp(answersText(asked, answers))})
		r.onChange()
	}
	return err
}

// deferredAnswer is the message a deferred question's answers go as: each question on one line
// as a Markdown quote (as the web's replies quote what they are about), its answer under it.
func deferredAnswer(questions []model.AskQuestion, answers map[string]any) string {
	var blocks []string
	for _, q := range questions {
		if a, _ := answers[q.Question].(string); model.JSTrim(a) != "" {
			blocks = append(blocks, "> Question: "+strings.Join(strings.Fields(q.Question), " ")+"\n\n"+a)
		}
	}
	return strings.Join(blocks, "\n\n")
}

// Dismiss drops question id, put off earlier, unanswered (the user told it another way, or it no
// longer matters), and tells its orchestrator, which would keep waiting for the answer: at once,
// or once it is back (as a worker's wake-ups; a Stop before that drops them all, this one too). A
// stale id is a 409.
func (r *headlessRunner) Dismiss(id string) error {
	r.mu.Lock()
	i := slices.IndexFunc(r.deferred, func(d model.HeadlessPending) bool { return d.ID == id })
	if i < 0 || r.answering[id] { // (being answered: no "no answer will come" after it)
		r.mu.Unlock()
		return errStaleQuestion
	}
	var asked []string
	for _, q := range r.deferred[i].Questions {
		asked = append(asked, strings.Join(strings.Fields(q.Question), " "))
	}
	r.deferred = slices.Delete(r.deferred, i, i+1)
	r.wakes = append(r.wakes, "[yoicks] deferred question dismissed by the user, no answer will come: "+strings.Join(asked, " / "))
	r.activity.Add(r.def.Name, activity.Event{Kind: "question_dismissed", Text: strings.Join(asked, " / ")})
	r.scheduleWakes()
	r.persist() // gone and its notice queued, in one save
	r.mu.Unlock()
	r.log("deferred question %s dismissed", id)
	r.onChange()
	return nil
}
