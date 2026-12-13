import { router } from "expo-router";
import { TasksScreen } from "@/screens/TasksScreen";
import { useLocusStore } from "@/store/useLocusStore";

export default function TasksRoute() {
  const startFocus = useLocusStore((s) => s.startFocus);
  return (
    <TasksScreen
      onStartTask={(taskId) => {
        startFocus(undefined, taskId);
        router.navigate("/");
      }}
    />
  );
}
