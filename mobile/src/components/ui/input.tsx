import { cn } from "@/lib/utils";
import { useState } from "react";
import { TextInput } from "react-native";
import { useThemeColors } from "@/theme";

// React Native Reusables input with the desktop focus treatment (border-ring on focus).
function Input({ className, onFocus, onBlur, ...props }: React.ComponentProps<typeof TextInput> & React.RefAttributes<TextInput>) {
  const [focused, setFocused] = useState(false);
  const colors = useThemeColors();
  return (
    <TextInput
      className={cn(
        "h-11 w-full min-w-0 rounded-md border border-input bg-input/30 px-3 py-0 font-sans text-[15px] text-foreground",
        focused && "border-ring/60",
        props.editable === false && "opacity-50",
        className,
      )}
      textAlignVertical="center"
      placeholderTextColor={colors.mutedForeground}
      selectionColor={colors.foreground}
      cursorColor={colors.foreground}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      {...props}
    />
  );
}

export { Input };
