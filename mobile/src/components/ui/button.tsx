import { TextClassContext } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import { Pressable } from "react-native";

// React Native Reusables button, with the desktop app's size scale (xs … icon-lg)
// stretched slightly for touch targets.
const buttonVariants = cva("group shrink-0 flex-row items-center justify-center gap-2 rounded-md", {
  variants: {
    variant: {
      default: "bg-primary active:bg-primary/85",
      destructive: "bg-destructive dark:bg-destructive/60 active:bg-destructive/85 dark:active:bg-destructive/50",
      outline: "border border-input bg-input/30 active:bg-input/60",
      secondary: "bg-secondary active:bg-accent",
      ghost: "active:bg-accent/70",
      link: "",
    },
    size: {
      default: "h-10 px-4",
      xs: "h-7 gap-1 px-2.5",
      sm: "h-9 gap-1.5 px-3",
      lg: "h-12 px-6",
      icon: "size-10",
      "icon-xs": "size-7",
      "icon-sm": "size-9",
      "icon-lg": "size-12",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

const buttonTextVariants = cva("font-sans text-sm font-medium text-foreground", {
  variants: {
    variant: {
      default: "text-primary-foreground",
      destructive: "text-white",
      outline: "text-foreground",
      secondary: "text-secondary-foreground",
      ghost: "text-foreground",
      link: "text-primary group-active:underline",
    },
    size: {
      default: "",
      xs: "text-xs",
      sm: "",
      lg: "text-[15px]",
      icon: "",
      "icon-xs": "",
      "icon-sm": "",
      "icon-lg": "",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

type ButtonProps = React.ComponentProps<typeof Pressable> &
  React.RefAttributes<typeof Pressable> &
  VariantProps<typeof buttonVariants>;

function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <TextClassContext.Provider value={buttonTextVariants({ variant, size })}>
      <Pressable
        className={cn(props.disabled && "opacity-50", buttonVariants({ variant, size }), className)}
        role="button"
        hitSlop={size === "icon-xs" || size === "xs" ? 6 : undefined}
        {...props}
      />
    </TextClassContext.Provider>
  );
}

export { Button, buttonTextVariants, buttonVariants };
export type { ButtonProps };
