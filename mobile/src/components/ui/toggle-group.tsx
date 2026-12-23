import { Icon } from '@/components/ui/icon';
import { TextClassContext } from '@/components/ui/text';
import { toggleVariants } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';
import * as ToggleGroupPrimitive from '@rn-primitives/toggle-group';
import type { VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { Platform } from 'react-native';

const ToggleGroupContext = React.createContext<
  (VariantProps<typeof toggleVariants> & { values: unknown[] }) | null
>(null);

const OUTLINE_HEIGHT = { default: 'h-10', sm: 'h-9', lg: 'h-11' };

function ToggleGroup({
  className,
  variant,
  size,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  // In order, so an item can tell whether the one before it is selected
  const values = React.Children.toArray(children).map((child) =>
    React.isValidElement<{ value?: unknown }>(child) ? child.props.value : undefined
  );
  return (
    <ToggleGroupPrimitive.Root
      className={cn(
        'flex flex-row items-center rounded-md shadow-none',
        Platform.select({ web: 'w-fit' }),
        // One border around the whole group, so the selected item's fill sits evenly inside it.
        // The group sets the height; pass another height here, not on the items.
        variant === 'outline' && ['border border-input', OUTLINE_HEIGHT[size ?? 'default']],
        className
      )}
      {...props}>
      <ToggleGroupContext.Provider value={{ variant, size, values }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

function useToggleGroupContext() {
  const context = React.useContext(ToggleGroupContext);
  if (context === null) {
    throw new Error(
      'ToggleGroup compound components cannot be rendered outside the ToggleGroup component'
    );
  }
  return context;
}

function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  isFirst,
  isLast,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  VariantProps<typeof toggleVariants> & {
    isFirst?: boolean;
    isLast?: boolean;
  }) {
  const context = useToggleGroupContext();
  const { value } = ToggleGroupPrimitive.useRootContext();
  const selected = ToggleGroupPrimitive.utils.getIsSelected(value, props.value);
  const before = context.values[context.values.indexOf(props.value) - 1];
  const besideSelected =
    selected || (typeof before === 'string' && ToggleGroupPrimitive.utils.getIsSelected(value, before));

  return (
    <TextClassContext.Provider
      value={cn(
        'text-sm text-foreground font-medium',
        selected
          ? 'text-accent-foreground'
          : Platform.select({ web: 'group-hover:text-muted-foreground' })
      )}>
      <ToggleGroupPrimitive.Item
        className={cn(
          toggleVariants({
            variant: context.variant || variant,
            size: context.size || size,
          }),
          props.disabled && 'opacity-50',
          selected && 'bg-accent',
          'min-w-0 shrink-0 rounded-none shadow-none',
          isFirst && 'rounded-l-md',
          isLast && 'rounded-r-md',
          // Only dividers between items, and none beside the selected one
          (context.variant === 'outline' || variant === 'outline') && [
            'h-auto self-stretch border-0 sm:h-auto',
            !isFirst && 'border-l',
            besideSelected && 'border-l-transparent',
            isFirst && 'rounded-l-[9px]',
            isLast && 'rounded-r-[9px]',
          ],
          Platform.select({
            web: 'flex-1 focus:z-10 focus-visible:z-10',
          }),
          className
        )}
        {...props}>
        {children}
      </ToggleGroupPrimitive.Item>
    </TextClassContext.Provider>
  );
}

function ToggleGroupIcon({ className, ...props }: React.ComponentProps<typeof Icon>) {
  const textClass = React.useContext(TextClassContext);
  return <Icon className={cn('size-4 shrink-0', textClass, className)} {...props} />;
}

export { ToggleGroup, ToggleGroupIcon, ToggleGroupItem };
