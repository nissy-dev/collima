import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";
import { cx } from "./cx";

export type ButtonVariant = "default" | "primary" | "quiet" | "accept" | "reject";

interface Look {
  variant?: ButtonVariant;
  /** Stretch to the full width of the container. */
  block?: boolean;
}

function className({ variant = "default", block }: Look, extra?: string) {
  return cx(styles.button, variant !== "default" && styles[variant], block && styles.block, extra);
}

export function Button({
  variant,
  block,
  className: extra,
  ...rest
}: Look & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={className({ variant, block }, extra)} {...rest} />;
}

/** A link that looks like a button, for navigation that is the main action of a view. */
export function ButtonLink({
  variant,
  block,
  className: extra,
  ...rest
}: Look & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={className({ variant, block }, extra)} {...rest} />;
}
