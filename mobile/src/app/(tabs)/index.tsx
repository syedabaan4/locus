import { router } from "expo-router";
import { FocusScreen } from "@/screens/FocusScreen";

export default function FocusRoute() {
  return <FocusScreen onNavigateTasks={() => router.navigate("/tasks")} />;
}
