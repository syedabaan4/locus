package app.locus.nativebridge

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet

/** The latest [LockState] JS sent, for everything native that shows the timer. Null while none runs. */
internal object TimerBoard {
  private val main = Handler(Looper.getMainLooper())
  private val listeners = CopyOnWriteArraySet<() -> Unit>()

  @Volatile
  var state: LockState? = null
    private set

  fun set(next: LockState?) {
    if (state == next) return
    state = next
    if (Looper.myLooper() == Looper.getMainLooper()) tell() else main.post { tell() }
  }

  private fun tell() = listeners.forEach { it() }

  /** Called on the main thread after each change. */
  fun listen(listener: () -> Unit) {
    listeners += listener
  }

  fun unlisten(listener: () -> Unit) {
    listeners -= listener
  }
}
