import { useState, type ReactNode } from 'react'
import { errorMessage } from '../api'
import { useToast } from '.'
import { Btn, CheckLine, Dialog } from './kit'

/**
 * HireLens emails nobody. HR copies the wording, tells the person themselves
 * and confirms it here, which records it in the audit log.
 */
export function TellDialog({
  title,
  sub,
  text,
  statement,
  confirmLabel = 'Confirm',
  cancelLabel = 'Not yet',
  onConfirm,
  onClose,
  children,
}: {
  title: string
  sub?: string
  /** The wording to pass on. */
  text: string
  /** What HR ticks, for example "I have let Sam know". */
  statement: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => Promise<void>
  onClose: () => void
  children?: ReactNode
}) {
  const toast = useToast()
  const [told, setTold] = useState(false)
  const [busy, setBusy] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast('Copied')
    } catch {
      toast('Could not copy. Select the text and copy it yourself.', true)
    }
  }

  const confirm = async () => {
    setBusy(true)
    try {
      await onConfirm()
    } catch (e) {
      toast(errorMessage(e), true)
      setBusy(false)
    }
  }

  return (
    <Dialog
      width={500}
      icon="checkCircle"
      tone="red"
      title={title}
      sub={sub}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>{cancelLabel}</Btn>
          <Btn kind="p" icon="check" busy={busy} disabled={!told} why="Tick that you have told them" onClick={() => void confirm()}>
            {confirmLabel}
          </Btn>
        </>
      }
    >
      <div className="paper" style={{ padding: '13px 16px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 190, overflow: 'auto' }}>
        {text}
      </div>
      <div>
        <Btn sm icon="doc" onClick={() => void copy()}>
          Copy text
        </Btn>
      </div>
      {children}
      <CheckLine on={told} onChange={setTold} className="in c" style={{ fontSize: 13.5 }}>
        {statement}
      </CheckLine>
    </Dialog>
  )
}
