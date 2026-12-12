"use client";

import {
  startTransition,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { useFormStatus } from "react-dom";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/**
 * False in the server HTML, true after hydration. The streamed submit button
 * is painted by the reveal script before this bundle runs. Until then it has
 * to stay disabled, or the click is a document POST that skips the dialog.
 */
function useConfirmHandlerReady() {
  return useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
}

/** redirect() and notFound() reject the action with a digest Next's boundaries handle. */
function isNextControlFlow(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("digest" in err)) return false;
  const digest = (err as { digest?: unknown }).digest;
  return (
    typeof digest === "string" &&
    (digest.startsWith("NEXT_REDIRECT") ||
      digest.startsWith("NEXT_HTTP_ERROR_FALLBACK") ||
      digest.startsWith("NEXT_NOT_FOUND"))
  );
}

function actionErrorMessage(err: unknown): string {
  if (isNextControlFlow(err)) return "That did not save. Nothing was changed.";
  if (err instanceof Error && err.message.trim() && !err.message.includes("\n")) {
    return err.message;
  }
  return "That did not save. Nothing was changed.";
}

/**
 * A form that opens ConfirmDialog instead of posting on the first submit.
 * Enter in a field and the trigger button both open the dialog. Cancel and
 * Esc leave the form unsent. Confirm runs the action and keeps the dialog
 * pending until that promise settles, then closes it.
 */
export function ConfirmForm({
  action,
  className,
  testId,
  children,
  footer,
  triggerLabel,
  pendingLabel,
  triggerClassName,
  triggerTestId,
  triggerAriaLabel,
  triggerDataText,
  title,
  description,
  confirmLabel,
  destructive = false,
}: {
  action: (formData: FormData) => void | Promise<void>;
  className?: string;
  testId?: string;
  children?: ReactNode;
  /** Rendered after the trigger, still inside the form (summaries). */
  footer?: ReactNode;
  triggerLabel: string;
  pendingLabel?: string;
  triggerClassName: string;
  triggerTestId: string;
  triggerAriaLabel?: string;
  /** RC marks 12px labels so the phone crawl treats them as labels. */
  triggerDataText?: "label";
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Thrown on the next render so RedirectBoundary / the not-found boundary
  // receive it. Rethrowing inside the action's .then() is an unhandled
  // rejection, and swallowing it leaves the dialog open on the new page.
  const [controlFlow, setControlFlow] = useState<unknown>(null);
  if (controlFlow) throw controlFlow;

  function closeAndRestore() {
    setOpen(false);
    setError(null);
    const trigger = triggerRef.current;
    if (!trigger) return;
    // After the dialog unmounts, put focus back on the control that opened it.
    setTimeout(() => trigger.focus(), 0);
  }

  function confirm() {
    const form = formRef.current;
    if (!form || pendingRef.current) return;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const formData = new FormData(form);
    // The action runs inside a transition so Next can attach the refreshed
    // route to the same response. The dialog stays up until that promise
    // settles — closing earlier lets a reload read the pre-commit page.
    return new Promise<void>((resolve) => {
      startTransition(() => {
        void Promise.resolve(action(formData)).then(
          () => {
            pendingRef.current = false;
            setPending(false);
            closeAndRestore();
            resolve();
          },
          (err: unknown) => {
            pendingRef.current = false;
            setPending(false);
            if (isNextControlFlow(err)) {
              setOpen(false);
              setControlFlow(err);
              resolve();
              return;
            }
            setError(actionErrorMessage(err));
            resolve();
          },
        );
      });
    });
  }

  return (
    <>
      <form
        ref={formRef}
        className={className}
        data-testid={testId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!event.currentTarget.checkValidity()) {
            event.currentTarget.reportValidity();
            return;
          }
          setError(null);
          setOpen(true);
        }}
      >
        {children}
        <ConfirmTrigger
          triggerRef={triggerRef}
          label={triggerLabel}
          pendingLabel={pendingLabel}
          busy={pending}
          className={triggerClassName}
          testId={triggerTestId}
          ariaLabel={triggerAriaLabel}
          dataText={triggerDataText}
        />
        {footer}
      </form>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (pendingRef.current) return;
          if (next) setOpen(true);
          else closeAndRestore();
        }}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        destructive={destructive}
        pending={pending}
        error={error}
        onConfirm={confirm}
      />
    </>
  );
}

function ConfirmTrigger({
  triggerRef,
  label,
  pendingLabel,
  busy,
  className,
  testId,
  ariaLabel,
  dataText,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  label: string;
  pendingLabel?: string;
  busy: boolean;
  className: string;
  testId: string;
  ariaLabel?: string;
  dataText?: "label";
}) {
  const { pending } = useFormStatus();
  const ready = useConfirmHandlerReady();
  const waiting = busy || pending;
  return (
    <button
      ref={triggerRef}
      type="submit"
      disabled={waiting || !ready}
      className={className}
      data-testid={testId}
      data-text={dataText}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
    >
      {waiting && pendingLabel ? pendingLabel : label}
    </button>
  );
}
