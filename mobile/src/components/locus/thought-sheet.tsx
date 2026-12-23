import { useRef, useState, type ComponentRef } from "react";
import type { TextInput } from "react-native";
import { Sheet } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";

/**
 * Takes down a stray thought during focus and puts it in Backlog, without touching the timer.
 * Stays mounted while closed, so an unfinished thought is still there next time.
 */
export function ThoughtSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const addTask = useLocusStore((s) => s.addTask);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState("");
  const [added, setAdded] = useState(false);

  const close = () => {
    setAdded(false);
    onClose();
  };

  const save = (stay: boolean) => {
    if (!text.trim()) {
      if (stay) inputRef.current?.focus();
      else close();
      return;
    }
    addTask(text, "backlog");
    setText("");
    if (stay) {
      setAdded(true);
      inputRef.current?.focus();
    } else {
      close();
      useToastStore.getState().show("Saved to Backlog", { durationMs: 2500 });
    }
  };

  return (
    <Sheet
      open={open}
      onClose={close}
      title="Save a thought"
      // The keyboard only opens for a field inside a modal once the modal is on screen
      onShow={() => setTimeout(() => inputRef.current?.focus(), 60)}
      footer={
        <>
          <Button variant="secondary" className="flex-1" onPress={() => save(true)}>
            <Text>Save and add another</Text>
          </Button>
          <Button className="flex-1" onPress={() => save(false)}>
            <Text>Save</Text>
          </Button>
        </>
      }
    >
      <Input
        ref={inputRef}
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => save(false)}
        returnKeyType="done"
        submitBehavior="submit"
        maxLength={200}
        placeholder={added ? "Saved. Add another" : "It goes to Backlog"}
        accessibilityLabel="Thought to save"
      />
    </Sheet>
  );
}
