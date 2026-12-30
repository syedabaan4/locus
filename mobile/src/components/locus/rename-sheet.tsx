import { useRef, useState, type ComponentRef } from "react";
import type { TextInput } from "react-native";
import { Sheet } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";

/** Changes a task's title. Give it the task's id as `key`, so it starts from that task's title. */
export function RenameSheet({
  open,
  title,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onSave: (title: string) => void;
}) {
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState(title);
  const next = text.trim();

  const save = () => {
    if (!next) return;
    if (next !== title) onSave(next);
    onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Rename task"
      // The actions sheet is still closing, and the keyboard stays shut until its window is gone
      onShow={() => setTimeout(() => inputRef.current?.focus(), 260)}
      footer={
        <Button className="flex-1" disabled={!next} onPress={save}>
          <Text>Save</Text>
        </Button>
      }
    >
      <Input
        ref={inputRef}
        value={text}
        onChangeText={setText}
        onSubmitEditing={save}
        returnKeyType="done"
        submitBehavior="submit"
        accessibilityLabel="Task title"
      />
    </Sheet>
  );
}
