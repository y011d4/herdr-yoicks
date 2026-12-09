package bridge

// The shared kernel (internal/model) under the names this package has always used: each file switches to model's
// own names as it moves to a package of its own, and these go with the last of them.

import "github.com/y011d4/herdr-yoicks/internal/model"

type (
	AgentInfo                  = model.AgentInfo
	PaneNode                   = model.PaneNode
	TabNode                    = model.TabNode
	WorktreeInfo               = model.WorktreeInfo
	WorkspaceNode              = model.WorkspaceNode
	HerdrInfo                  = model.HerdrInfo
	Focus                      = model.Focus
	State                      = model.State
	StatusChange               = model.StatusChange
	OrchestratorView           = model.OrchestratorView
	HeadlessView               = model.HeadlessView
	HeadlessOutgoing           = model.HeadlessOutgoing
	HeadlessCompact            = model.HeadlessCompact
	HeadlessCompaction         = model.HeadlessCompaction
	HeadlessModel              = model.HeadlessModel
	HeadlessPending            = model.HeadlessPending
	HeadlessUsage              = model.HeadlessUsage
	UsageWindow                = model.UsageWindow
	ScopedWindow               = model.ScopedWindow
	HeadlessWarning            = model.HeadlessWarning
	SentMessage                = model.SentMessage
	SentImage                  = model.SentImage
	TodoItem                   = model.TodoItem
	ScheduleResult             = model.ScheduleResult
	ScheduleView               = model.ScheduleView
	ActivityMark               = model.ActivityMark
	HerdrError                 = model.HerdrError
	LifecycleError             = model.LifecycleError
	Rpc                        = model.Rpc
	RawPane                    = model.RawPane
	RawAgentSession            = model.RawAgentSession
	RawTab                     = model.RawTab
	RawWorktree                = model.RawWorktree
	RawWorkspace               = model.RawWorkspace
	RawSnapshot                = model.RawSnapshot
	RawAgentSeqs               = model.RawAgentSeqs
	ClientState                = model.ClientState
	ClaudeCheck                = model.ClaudeCheck
	CritReviewView             = model.CritReviewView
	WsStateMessage             = model.WsStateMessage
	WsAgentStatusMessage       = model.WsAgentStatusMessage
	WsOrchestratorAlertMessage = model.WsOrchestratorAlertMessage
	WsPongMessage              = model.WsPongMessage
	WsPaneOutputMessage        = model.WsPaneOutputMessage
	WsPaneGoneMessage          = model.WsPaneGoneMessage
	WsTranscriptItemsMessage   = model.WsTranscriptItemsMessage
	TimelineItem               = model.TimelineItem
	TodoEntry                  = model.TodoEntry
	AskOption                  = model.AskOption
	AskQuestion                = model.AskQuestion
	tailWriter                 = model.TailWriter
)

const jsSpace = model.JSSpace

var (
	nowMs               = model.NowMs
	str                 = model.Str
	createState         = model.CreateState
	applyCompletionSeqs = model.ApplyCompletionSeqs
	agentsOfAccount     = model.AgentsOfAccount
	herdrCode           = model.HerdrCode
	strp                = model.Strp
	firstNonEmpty       = model.FirstNonEmpty
	jsLen               = model.JSLen
	jsSlice             = model.JSSlice
	isJSSpace           = model.IsJSSpace
	jsTrimEnd           = model.JSTrimEnd
	jsTrim              = model.JSTrim
	jsParseInt          = model.JSParseInt
	asciiLower          = model.ASCIILower
	marshalRaw          = model.MarshalRaw
	jsTruthy            = model.JSTruthy
	truncateUnits       = model.TruncateUnits
	oneLine             = model.OneLine
	ansiEscape          = model.ANSIEscape
	stripAnsi           = model.StripANSI
	clip                = model.Clip
	childSysProcAttr    = model.ChildSysProcAttr
	jsField             = model.JSField
	jsString            = model.JSString
	agentFromResult     = model.AgentFromResult
	paneReadText        = model.PaneReadText
)
