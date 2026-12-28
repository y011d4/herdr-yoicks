/**
 * settings/parts.tsx — what Settings and a Desk's Schedules are drawn with, so that what means the same looks the same:
 * a section (Section), its rows (Row, and by what a row is for: SwitchRow, EditRow with its EditBox, LinkRow) and its
 * buttons (FormButton, ActionButton, EditButton). A row or a button has no margin of its own: its place gives it one.
 */
import { Button, type ButtonProps, Paper, Switch, type SwitchProps, Text, UnstyledButton } from '@mantine/core';
import type { ComponentProps, ReactNode } from 'react';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper className="settings-section overflow-hidden" withBorder radius={10} bg="dark.7" mb={20}>
      <Text
        className="settings-section-title border-b border-(--color-border)"
        px={16}
        py={10}
        bg="dark.6"
        fz={11}
        fw={600}
        c="dimmed"
        tt="uppercase"
        lts="0.08em"
      >
        {title}
      </Text>
      {children}
    </Paper>
  );
}

// a row's box, whatever the row does; settings-row, as -label and -value in it, has no CSS: the tests and e2e read the
// rows by them
const ROW =
  'settings-row flex min-h-11 items-center gap-3 border-b border-(--color-border) px-4 py-3.5 last:border-b-0';

/** A row's name, what it is about under it. */
const RowLabel = ({ label, hint }: { label: string; hint?: string }) => (
  <Text className="settings-row-label" flex={1} fz={15}>
    {label}
    {hint && (
      <Text span display="block" fz={12} c="dimmed" data-hint>
        {hint}
      </Text>
    )}
  </Text>
);

/** A row that says something: its value beside its name; or one that holds what it is given. */
export function Row({
  label,
  hint,
  value,
  valueId,
  children,
}: {
  label?: string;
  hint?: string;
  value?: string;
  valueId?: string;
  children?: ReactNode;
}) {
  return (
    <div className={ROW}>
      {label && <RowLabel label={label} hint={hint} />}
      {value !== undefined && (
        <Text className="settings-row-value" id={valueId} fz={13} c="dimmed">
          {value}
        </Text>
      )}
      {children}
    </div>
  );
}

/** What a row turns on and off, at once. */
export const Toggle = (props: SwitchProps) => (
  <Switch className="toggle" size="lg" withThumbIndicator={false} {...props} />
);

/** A row that turns what it names on and off. */
export const SwitchRow = ({
  label,
  hint,
  onChange,
  ...toggle
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) => (
  <Row label={label} hint={hint}>
    <Toggle aria-label={label} onChange={(e) => onChange(e.currentTarget.checked)} {...toggle} />
  </Row>
);

/** A row whose value an editor under it (EditBox) changes, which an EditButton at its end opens. The value is under its
 *  name, not beside it: it can be long (an address, or a command, `mono`). */
export const EditRow = ({
  label,
  value,
  valueId,
  mono,
  children,
  ...row
}: {
  label: string;
  value: string;
  valueId?: string;
  mono?: boolean;
  children: ReactNode;
}) => (
  <div className={ROW} {...row}>
    <div className="min-w-0 flex-1">
      <Text className="settings-row-label" fz={15}>
        {label}
      </Text>
      <Text
        className="settings-row-value wrap-anywhere"
        id={valueId}
        fz={13}
        c="dimmed"
        ff={mono ? 'monospace' : undefined}
      >
        {value}
      </Text>
    </div>
    {children}
  </div>
);

/** What an EditRow's Edit opens, under it. */
export const EditBox = (props: ComponentProps<'div'>) => (
  <div className="settings-row border-b border-(--color-border) bg-(--color-bg) px-4 py-3 last:border-b-0" {...props} />
);

/** A row that opens another screen (`action`: its hook), with what is to be known of that one before, if anything. */
export const LinkRow = ({
  action,
  label,
  hint,
  value,
  danger,
  onClick,
}: {
  action: string;
  label: string;
  hint: string;
  value: string;
  danger?: boolean;
  onClick: () => void;
}) => (
  <UnstyledButton className={`${ROW} w-full hover:bg-(--color-surface-2)`} onClick={onClick} data-action={action}>
    <RowLabel label={label} hint={hint} />
    {value && (
      <Text className="settings-row-value" fz={13} c={danger ? 'blocked' : 'dimmed'}>
        {value}
      </Text>
    )}
    <Text c="dimmed" fz={20} lh={1} aria-hidden>
      &#8250;
    </Text>
  </UnstyledButton>
);

// a button's props but its size, which is its kind's
type KindProps = Omit<ButtonProps, 'size' | 'h' | 'px' | 'fz'> & Omit<ComponentProps<'button'>, keyof ButtonProps>;

/** What a form ends with: Save, Add or Set, and beside it Cancel (`variant="default"`). */
export const FormButton = (props: KindProps) => <Button h={36} px={18} fz={13} {...props} />;

/** An EditRow's. */
export const EditButton = (props: Omit<KindProps, 'variant' | 'children'>) => (
  <Button variant="default" h={32} px={12} fz={13} {...props}>
    Edit
  </Button>
);

/** What acts on the thing on show, by itself or after a confirm (Move later, Run now, Take out…: `c="blocked"` where it
 *  ends or deletes), or opens a form for one more (Add a variable). */
export const ActionButton = (props: Omit<KindProps, 'variant'>) => (
  <Button variant="default" h={36} px={12} fz={13} {...props} />
);
