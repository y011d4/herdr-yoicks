/** The questions waiting on the user: the work Desk's own, and a worker's (review, p1) from its transcript. */
import type { HeadlessView, QuestionResponse } from '../../web/src/types.ts';

/** work's orchestrator's AskUserQuestion, three questions (its State's `headless.pending`) */
export const deskQuestion: NonNullable<HeadlessView['pending']> = {
  id: 'q1',
  questions: [
    {
      question: 'Which PR should go first?',
      header: 'Order',
      multiSelect: false,
      options: [
        { label: '#112', description: 'the toast scrollbar fix' },
        { label: 'PR3', description: 'the agents list' },
      ],
    },
    {
      question: 'Which checks should it pass before the merge?',
      header: 'Checks',
      multiSelect: true,
      options: [
        { label: 'CI', description: 'every job green' },
        { label: 'Screenshots', description: 'the changed screens approved' },
      ],
    },
    {
      question: 'Deploy right after the merge?',
      header: 'Deploy',
      multiSelect: false,
      options: [
        { label: 'Yes', description: "once main's run is green" },
        { label: 'Later', description: 'with the next one' },
      ],
    },
  ],
};

/** A blocked pane's open AskUserQuestion, from its transcript (GET /api/panes/:id/question); none for any other pane (its
 *  screen is read then). review's (p1): its first question is the one its screen shows, then a multiSelect one and one with
 *  previews. */
export const questions: Record<string, QuestionResponse> = {
  p1: {
    id: 'toolu_01review',
    questions: [
      {
        question: 'Run the Go tests now as well?',
        header: 'Tests',
        multiSelect: false,
        options: [
          { label: 'Yes', description: 'Run go test ./... in the repo' },
          { label: 'No', description: 'Skip them for now' },
        ],
      },
      {
        question: 'What should the review cover besides the diff?',
        header: 'Checks',
        multiSelect: true,
        options: [
          { label: 'Types', description: 'pnpm run check:contract' },
          { label: 'Screens', description: "The PR's screenshots, phone and PC" },
          { label: 'Docs', description: 'The pages the change should update' },
        ],
      },
      {
        question: 'How should the review comment look?',
        header: 'Comment',
        multiSelect: false,
        options: [
          { label: 'A summary', description: '', preview: '## Review of #109\n- 2 findings\n- tests: 282 passed' },
          {
            label: 'Inline',
            description: '',
            preview:
              'web/src/ui/Toasts.tsx:42\n  The toast covers the composer on a phone.\n\nweb/src/notify.ts:18\n  A second toast replaces the first one.',
          },
          { label: 'Both', description: '', preview: '## Review of #109\n- 2 findings, inline\n- tests: 282 passed' },
        ],
      },
    ],
  },
};
