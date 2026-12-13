import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { Pressable, View } from "react-native";

/** A bordered group of rows divided by hairlines (the desktop Item list). */
export function List({ children, className }: { children: ReactNode; className?: string }) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <View className={cn("overflow-hidden rounded-xl border border-border bg-card", className)}>
      {items.map((child, i) => (
        <Fragment key={child.key ?? i}>
          {i > 0 && <View className="ml-4 h-px bg-border" />}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

export function ListRow({
  children,
  onPress,
  onLongPress,
  className,
}: {
  children: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  className?: string;
}) {
  const cls = cn("min-h-14 flex-row items-center gap-3 px-4 py-3", className);
  if (!onPress && !onLongPress) return <View className={cls}>{children}</View>;
  return (
    <Pressable className={cn(cls, "active:bg-accent/50")} onPress={onPress} onLongPress={onLongPress}>
      {children}
    </Pressable>
  );
}

/** Plain sentence-case label above a group. */
export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <View className="mb-2 flex-row items-center justify-between px-1">
      <Text className="text-[13px] font-medium text-muted-foreground">{children}</Text>
      {right}
    </View>
  );
}
