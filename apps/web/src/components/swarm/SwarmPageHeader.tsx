import type { ReactNode } from "react";

export function SwarmPageHeader({
  title,
  description,
  children,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs [--control-radius:var(--radius-md)]">
      <h3 className="mr-auto flex min-h-6 min-w-0 items-center gap-1.5 text-sm font-medium wrap-anywhere text-foreground">
        {title}
      </h3>
      {children}
      {description && (
        <div className="order-1 w-full wrap-anywhere text-muted-foreground">{description}</div>
      )}
    </header>
  );
}
