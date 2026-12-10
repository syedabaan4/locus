import type { ReactNode } from "react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

interface StateEmptyProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function StateEmpty({ title, description, children, compact = false, className }: StateEmptyProps) {
  return (
    <Empty className={cn(compact ? "gap-3 p-6 md:p-6" : "gap-4 p-10 md:p-14", className)}>
      <EmptyHeader className="gap-1">
        <EmptyTitle className={compact ? "text-sm" : "text-base"}>{title}</EmptyTitle>
        {description && (
          <EmptyDescription className={compact ? "text-xs/relaxed" : undefined}>{description}</EmptyDescription>
        )}
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}
