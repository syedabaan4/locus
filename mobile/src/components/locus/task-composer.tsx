import { CalendarClock, Clock, CornerDownLeft } from "lucide-react-native";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, Keyboard, View, type TextInput } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { DeadlineSheet } from "@/components/locus/deadline-sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { defaultDeadlineDraft, formatDateShort, formatDuration, formatTimeOfDay } from "@/format";
import { ESTIMATE_CHOICES } from "@/lib/task-estimate";
import { useLocusStore } from "@/store/useLocusStore";
import type { DeadlineDraft } from "@/types";

type List = "today" | "backlog";

const LIST_LABEL: Record<List, string> = { today: "Today", backlog: "Backlog" };

/** The "Add a task" box. While it's in use, chips below it set the list, estimate and deadline. */
export function TaskComposer({ filter, onShowList }: { filter: List | "done"; onShowList: (list: List) => void }) {
  const addTask = useLocusStore((s) => s.addTask);
  const settings = useLocusStore((s) => s.settings);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [listChoice, setListChoice] = useState<List | null>(null);
  const [chosenSec, setChosenSec] = useState<number | null>(null);
  const [choosingEstimate, setChoosingEstimate] = useState(false);
  const [deadline, setDeadline] = useState<DeadlineDraft | null>(null);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [savedTo, setSavedTo] = useState<List | null>(null);
  // The deadline sheet takes the keyboard; it comes back to the box afterwards
  const returnToBox = useRef(false);

  const title = text.trim();
  const list = listChoice ?? (filter === "backlog" ? "backlog" : "today");
  const inUse = focused || deadlineOpen || title !== "" || chosenSec != null || deadline != null;

  // Once the box is put away, it follows the list on screen again
  if (!inUse && (listChoice != null || choosingEstimate)) {
    setListChoice(null);
    setChoosingEstimate(false);
  }

  // Closing the keyboard with Back leaves the box focused on Android
  useEffect(() => {
    if (!focused) return;
    const sub = Keyboard.addListener("keyboardDidHide", () => inputRef.current?.blur());
    return () => sub.remove();
  }, [focused]);

  useEffect(() => {
    if (!savedTo) return;
    const id = setTimeout(() => setSavedTo(null), 4000);
    return () => clearTimeout(id);
  }, [savedTo]);

  const add = () => {
    if (!title) return;
    addTask(title, list, deadline, chosenSec);
    setText("");
    setChosenSec(null);
    setChoosingEstimate(false);
    setDeadline(null);
    if (filter === "done") {
      onShowList(list);
    } else if (list !== filter) {
      setSavedTo(list);
      AccessibilityInfo.announceForAccessibility(`Saved to ${LIST_LABEL[list]}`);
    }
  };

  const openDeadline = () => {
    returnToBox.current = focused;
    setDeadlineOpen(true);
    inputRef.current?.blur();
  };

  const closeDeadline = () => {
    setDeadlineOpen(false);
    if (!returnToBox.current) return;
    returnToBox.current = false;
    setFocused(true);
    // The keyboard only opens once the sheet's window is gone
    setTimeout(() => inputRef.current?.focus(), 80);
  };

  return (
    <View className="gap-2">
      <View className="flex-row items-center rounded-md border border-input bg-input/30 pr-1.5">
        <Input
          ref={inputRef}
          value={text}
          onChangeText={(v) => {
            setText(v);
            setSavedTo(null);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={add}
          returnKeyType="done"
          submitBehavior="submit"
          placeholder={
            savedTo ? `Saved to ${LIST_LABEL[savedTo]}. Add another` : list === "backlog" ? "Add to backlog…" : "Add a task…"
          }
          className="flex-1 border-0 bg-transparent"
          accessibilityLabel="New task"
        />
        {title ? (
          <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)}>
            <Button size="xs" onPress={add} accessibilityLabel="Add task">
              <Text>Add</Text>
              <Icon as={CornerDownLeft} className="size-3" />
            </Button>
          </Animated.View>
        ) : null}
      </View>

      {inUse && (
        <Animated.View entering={FadeIn.duration(120)} className="flex-row flex-wrap items-center gap-1.5">
          <View className="flex-row gap-1.5" accessibilityRole="radiogroup" accessibilityLabel="List">
            {(["today", "backlog"] as const).map((l) => (
              <Button
                key={l}
                size="xs"
                variant={l === list ? "default" : "secondary"}
                className="h-8 rounded-full"
                role="radio"
                accessibilityState={{ checked: l === list }}
                onPress={() => setListChoice(l)}
              >
                <Text>{LIST_LABEL[l]}</Text>
              </Button>
            ))}
          </View>
          <Button
            size="xs"
            variant="secondary"
            className="h-8 rounded-full"
            accessibilityLabel={chosenSec != null ? `Estimate, ${formatDuration(chosenSec)}` : "Set an estimate"}
            accessibilityState={{ expanded: choosingEstimate }}
            onPress={() => setChoosingEstimate((v) => !v)}
          >
            <Icon as={Clock} className="size-3.5" />
            <Text className="tabular-nums">{chosenSec != null ? formatDuration(chosenSec) : "Estimate"}</Text>
          </Button>
          <Button
            size="xs"
            variant="secondary"
            className="h-8 rounded-full"
            accessibilityLabel={deadline?.dueAtUtc != null ? "Edit deadline and reminders" : "Set deadline and reminders"}
            onPress={openDeadline}
          >
            <Icon as={CalendarClock} className={deadline?.dueAtUtc != null ? "size-3.5 text-overtime" : "size-3.5"} />
            <Text className={deadline?.dueAtUtc != null ? "text-overtime tabular-nums" : undefined}>
              {deadline?.dueAtUtc != null
                ? `${formatDateShort(deadline.dueAtUtc)} ${formatTimeOfDay(deadline.dueAtUtc)}`
                : "Deadline"}
            </Text>
          </Button>
        </Animated.View>
      )}

      {inUse && choosingEstimate && (
        <Animated.View
          entering={FadeIn.duration(120)}
          className="flex-row flex-wrap gap-1.5"
          accessibilityRole="radiogroup"
          accessibilityLabel="Estimate"
        >
          {[...ESTIMATE_CHOICES, null].map((sec) => (
            <Button
              key={sec ?? "none"}
              size="xs"
              variant={sec === chosenSec ? "default" : "outline"}
              className="h-8 rounded-full"
              role="radio"
              accessibilityState={{ checked: sec === chosenSec }}
              onPress={() => {
                setChosenSec(sec);
                setChoosingEstimate(false);
              }}
            >
              <Text className="tabular-nums">{sec != null ? formatDuration(sec) : "None"}</Text>
            </Button>
          ))}
        </Animated.View>
      )}

      {deadlineOpen && (
        <DeadlineSheet
          title={title || "New task"}
          initial={deadline ?? defaultDeadlineDraft(settings)}
          hasExisting={deadline?.dueAtUtc != null}
          onClose={closeDeadline}
          onClear={() => {
            setDeadline(null);
            closeDeadline();
          }}
          onSave={(d) => {
            setDeadline(d);
            closeDeadline();
          }}
        />
      )}
    </View>
  );
}
