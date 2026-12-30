package app.locus.nativebridge

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

/** Runs a background task in JS, starting JS first if the process was just created. */
internal object JsTasks {
  private const val TAG = "LocusBackground"
  private val main = Handler(Looper.getMainLooper())

  /**
   * Call on the main thread. [done] runs once, when the task has finished, timed out or couldn't
   * start. If JS itself never comes up it doesn't run, so callers need a time limit of their own; the
   * function returned gives up on a task that is still waiting for JS.
   */
  fun run(
    context: Context,
    name: String,
    data: Map<String, String>,
    timeoutMs: Long,
    done: () -> Unit
  ): () -> Unit {
    var over = false
    val finish = {
      if (!over) {
        over = true
        done()
      }
    }
    val host = (context.applicationContext as? ReactApplication)?.reactHost
    if (host == null) {
      finish()
      return {}
    }
    try {
      val current = host.currentReactContext
      if (current != null) {
        start(current, name, data, timeoutMs, finish)
      } else {
        host.addReactInstanceEventListener(object : ReactInstanceEventListener {
          override fun onReactContextInitialized(context: ReactContext) {
            host.removeReactInstanceEventListener(this)
            main.post { if (!over) start(context, name, data, timeoutMs, finish) }
          }
        })
        host.start()
      }
    } catch (e: Exception) {
      Log.w(TAG, "Couldn't start JS for $name: ${e.message}")
      finish()
    }
    return { over = true }
  }

  private fun start(
    context: ReactContext,
    name: String,
    data: Map<String, String>,
    timeoutMs: Long,
    finish: () -> Unit
  ) {
    try {
      val tasks = HeadlessJsTaskContext.getInstance(context)
      var id = -1
      val listener = object : HeadlessJsTaskEventListener {
        override fun onHeadlessJsTaskStart(taskId: Int) = Unit

        override fun onHeadlessJsTaskFinish(taskId: Int) {
          if (taskId != id) return
          tasks.removeTaskEventListener(this)
          finish()
        }
      }
      tasks.addTaskEventListener(listener)
      val map = Arguments.createMap().apply { data.forEach { (key, value) -> putString(key, value) } }
      id = tasks.startTask(HeadlessJsTaskConfig(name, map, timeoutMs, true))
    } catch (e: Exception) {
      Log.w(TAG, "$name failed: ${e.message}")
      finish()
    }
  }
}
