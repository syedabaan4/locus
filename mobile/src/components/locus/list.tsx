import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { ChevronRight } from "lucide-react-native";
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

/** A setting: title, optional description, and its control on the right. */
export function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <ListRow className="py-3.5">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-[15px]">{title}</Text>
        {description ? <Text className="text-[13px] leading-5 text-muted-foreground">{description}</Text> : null}
      </View>
      {children}
    </ListRow>
  );
}

/** A row that opens another page or sheet, with its current value on the right. */
export function LinkRow({
  title,
  description,
  value,
  onPress,
}: {
  title: string;
  description?: string;
  value?: string;
  onPress: () => void;
}) {
  return (
    <ListRow className="py-3.5" onPress={onPress}>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-[15px]">{title}</Text>
        {description ? (
          <Text className="text-[13px] leading-5 text-muted-foreground" numberOfLines={1}>
            {description}
          </Text>
        ) : null}
      </View>
      {value ? <Text className="text-[13px] text-muted-foreground tabular-nums">{value}</Text> : null}
      <Icon as={ChevronRight} className="size-4 text-muted-foreground" />
    </ListRow>
  );
}
