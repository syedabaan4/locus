package app.locus.nativebridge

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.os.SystemClock
import android.text.format.DateFormat
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import androidx.core.graphics.Insets
import java.util.Date
import kotlin.math.abs

/** Where everything goes, in dp. The numbers are the mockup's, 413 by 919. */
internal data class LockLayout(
  val left: Float,
  val width: Float,
  /** Font size of the digits. */
  val digit: Float,
  val clock: Float,
  val time: Float,
  val track: Float,
  val info: Float,
  val controls: Float
) {
  companion object {
    private const val LOCO_ABOVE_BAR = LockTrack.LOCO - 4
    private const val BAR_TO_INFO = 28f
    private const val INFO = 24f
    const val CONTROLS = 64f
    private const val FIXED = LOCO_ABOVE_BAR + BAR_TO_INFO + INFO + CONTROLS

    /** On a smaller screen the space goes first, and only then the size of the digits. */
    fun of(w: Float, h: Float, insetLeft: Float, insetTop: Float, insetRight: Float, insetBottom: Float, digits: Int): LockLayout {
      val room = w - insetLeft - insetRight
      val width = (room - 56).coerceIn(1f, 480f)
      val left = insetLeft + (room - width) / 2
      val fit = width / 357 * if (digits <= 2) 300f else 594f / digits

      // Above the time, under it, under the task and under the buttons
      val wide = floatArrayOf(maxOf(100f, insetTop + 28), 46f, 69f, maxOf(62f, insetBottom + 24))
      val tight = floatArrayOf(insetTop + 28, 12f, 24f, maxOf(28f, insetBottom + 18))
      val spare = h - FIXED - fit * LockTime.HEIGHT - tight.sum()
      val k = (spare / (wide.sum() - tight.sum()).coerceAtLeast(1f)).coerceIn(0f, 1f)
      val gaps = FloatArray(4) { tight[it] + (wide[it] - tight[it]) * k }
      val digit = if (spare >= 0) fit else (fit + spare / LockTime.HEIGHT).coerceAtLeast(24f)

      val left4over = (h - FIXED - digit * LockTime.HEIGHT - gaps.sum()).coerceAtLeast(0f)
      val time = gaps[0] + left4over * .35f
      val controls = h - gaps[3] - CONTROLS
      val info = controls - gaps[2] - INFO
      return LockLayout(left, width, digit, time - 26 - 24 * k, time, info - BAR_TO_INFO, info, controls)
    }
  }
}

/**
 * The full-screen timer. It draws the state it is given and keeps nothing of its own but what a
 * finger is doing, and [rest] ends that too.
 */
@SuppressLint("ViewConstructor")
internal class LockTimerView(context: Context) : ViewGroup(context) {
  var onAction: (LockState.Control) -> Unit = {}
  /** A swipe up, or the handle. */
  var onLeave: () -> Unit = {}
  var onTouched: () -> Unit = {}

  private val density = resources.displayMetrics.density
  // The time is as big as can be already, but the words follow the phone's text size
  private val textScale = resources.configuration.fontScale.coerceIn(.85f, 1.3f)

  private val time = LockTime(context)
  private val clock = LockClock(context)
  private val track = LockTrack(context).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
  private val info = LockInfo(context, textScale)
  private val primary = LockPill(context, textScale)
  private val secondary = LockPill(context, textScale)
  private val stop = LockStop(context)
  private val handle = LockHandle(context)
  private val parts = listOf(clock, time, track, info, primary, secondary, stop, handle)
  private val buttons = listOf(primary, secondary, stop)

  private var state: LockState? = null
  private var shownAtMs = 0L
  private var insets = Insets.NONE

  var dimmed = false
    private set
  private val dim = Eased(context, 500, EASE_FADE, 0f) { applyDim() }
  private val pulled = Eased(context, 220, EASE_OUT, 0f) { place() }
  private var shift = 0 to 0

  /** Two quick taps are one: the second would land on the button the first one brought. */
  private var ignoreTapsUntilMs = 0L
  private var hintUntilMs = 0L
  private val hintOver = Runnable { showInfo() }

  init {
    setBackgroundColor(BACKGROUND)
    clipChildren = false
    isMotionEventSplittingEnabled = false // One finger at a time
    parts.forEach(::addView)
    buttons.forEach { it.onRun = ::tapped }
    stop.onTooShort = {
      hintUntilMs = SystemClock.uptimeMillis() + HINT_MS
      showInfo()
      removeCallbacks(hintOver)
      postDelayed(hintOver, HINT_MS)
    }
    handle.setOnClickListener { onLeave() }
    time.describe = ::description
  }

  fun setInsets(next: Insets) {
    if (next == insets) return
    insets = next
    requestLayout()
  }

  /** [animate] is off for the first picture, and whenever the view comes back. */
  fun show(next: LockState, nowMs: Long, animate: Boolean) {
    val before = state
    if (!DeskPolicy.sameButtons(before, next)) {
      buttons.forEach { it.letGo() }
      hintUntilMs = 0L
      val stops = next.secondary?.action == "stop"
      primary.bind(next.primary, main = true)
      secondary.bind(next.secondary.takeUnless { stops }, main = false)
      stop.bind(next.secondary.takeIf { stops })
      requestLayout()
    }
    state = next
    shownAtMs = nowMs
    val digits = time.digitCount
    time.show(next, nowMs, animate)
    if (time.digitCount != digits) requestLayout()
    track.show(next, nowMs, animate)
    clock.show(DateFormat.getTimeFormat(context).format(Date(nowMs)))
    showInfo()
    shift = DeskPolicy.shift(nowMs)
    place()
  }

  fun setDimmed(next: Boolean, animate: Boolean) {
    if (next && !dimmed) buttons.forEach { it.letGo() }
    dimmed = next
    time.onWake = if (next) onTouched else null
    dim.to(if (next) 1f else 0f, animate)
  }

  /** Puts everything where it belongs, now. For when nobody is looking. */
  fun rest() {
    endGesture()
    parts.forEach { it.rest() }
    dim.finish()
    pulled.to(0f, animate = false)
    hintUntilMs = 0L
    showInfo()
  }

  private fun showInfo() {
    val state = state ?: return
    val hinting = SystemClock.uptimeMillis() < hintUntilMs
    info.show(state.label, if (hinting) "Hold to stop" else meta(state))
  }

  private fun meta(state: LockState): String = state.meta
    ?: (state.clock as? LockState.Clock.Down)?.let { "Until ${DateFormat.getTimeFormat(context).format(Date(it.endsAtMs))}" }
    ?: ""

  private fun description(): String {
    val state = state ?: return ""
    val seconds = state.seconds(shownAtMs)
    val unit = LockTime.unit(state, seconds)
    val minutes = seconds / 60
    val counted = when {
      state.kind == LockState.Kind.BREAK_OVER -> "$unit, next round $minutes minutes"
      state.kind == LockState.Kind.ENDED || (minutes == 0 && unit.startsWith("Under")) -> unit
      unit.startsWith("minutes") -> if (minutes == 1) unit.replaceFirst("minutes", "1 minute") else "$minutes $unit"
      else -> "$unit, $minutes ${if (minutes == 1) "minute" else "minutes"}"
    }
    return (listOf(counted) + listOf(state.label, meta(state)).filter { it.isNotBlank() && it != unit }).joinToString(", ")
  }

  private fun tapped(button: LockButton) {
    val now = SystemClock.uptimeMillis()
    // The buttons are still fading out
    if (dimmed) return onTouched()
    if (now < ignoreTapsUntilMs) return
    // Only a time, so whatever happens to the action, the buttons work again
    ignoreTapsUntilMs = now + SECOND_TAP_MS
    button.busyUntilMs = ignoreTapsUntilMs
    button.invalidate()
    button.control?.let(onAction)
  }

  // --- Fingers ---

  private enum class Gesture { NONE, TOUCH, SWIPE, SWALLOWED, LOST }

  private var gesture = Gesture.NONE
  private var pointer = 0
  private var downX = 0f
  private var downY = 0f
  private var velocity: VelocityTracker? = null

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        endGesture()
        pointer = event.getPointerId(0)
        downX = event.x
        downY = event.y
        velocity = VelocityTracker.obtain()
        // On the desk a tap only wakes it. Nobody can aim at buttons that aren't there.
        gesture = if (dimmed) Gesture.SWALLOWED else Gesture.TOUCH
        onTouched()
      }
      MotionEvent.ACTION_POINTER_UP -> if (event.getPointerId(event.actionIndex) == pointer) lose(event)
    }
    val index = event.findPointerIndex(pointer)
    if (index >= 0) velocity?.addMovement(event)
    val up = if (index >= 0) downY - event.getY(index) else 0f
    val aside = if (index >= 0) abs(event.getX(index) - downX) else 0f

    if (event.actionMasked == MotionEvent.ACTION_MOVE && gesture != Gesture.LOST) {
      if (gesture != Gesture.SWIPE && up > dp(24f) && up > aside * 1.5f) {
        cancelChildren(event)
        gesture = Gesture.SWIPE
      }
      if (gesture == Gesture.SWIPE) pulled.to((up * .35f).coerceIn(0f, dp(48f)), animate = false)
    }
    // Before the action below ends it, but after the children had their say
    if (gesture == Gesture.TOUCH) super.dispatchTouchEvent(event)

    when (event.actionMasked) {
      MotionEvent.ACTION_UP -> {
        val swiped = gesture == Gesture.SWIPE && (up > dp(72f) || flung() && up > dp(24f))
        endGesture()
        onTouched()
        if (swiped) onLeave()
      }
      MotionEvent.ACTION_CANCEL -> endGesture()
    }
    return true
  }

  private fun flung(): Boolean {
    val v = velocity ?: return false
    v.computeCurrentVelocity(1000)
    return -v.getYVelocity(pointer) > dp(500f)
  }

  /** The finger this began with is gone but another is still down. Better nothing than a guess. */
  private fun lose(event: MotionEvent) {
    if (gesture == Gesture.TOUCH) cancelChildren(event)
    gesture = Gesture.LOST
    pulled.to(0f, animate = true)
  }

  private fun cancelChildren(event: MotionEvent) {
    if (gesture != Gesture.TOUCH) return
    val cancel = MotionEvent.obtain(event)
    cancel.action = MotionEvent.ACTION_CANCEL
    super.dispatchTouchEvent(cancel)
    cancel.recycle()
  }

  private fun endGesture() {
    gesture = Gesture.NONE
    velocity?.recycle()
    velocity = null
    pulled.to(0f, animate = true)
  }

  /** A screen reader moves over the screen without touching it. */
  override fun dispatchHoverEvent(event: MotionEvent): Boolean {
    onTouched()
    return super.dispatchHoverEvent(event)
  }

  // --- Placing ---

  private fun applyDim() {
    parts.forEach { it.dim = dim.value }
    setBackgroundColor(if (dim.value >= 1f) BLACK else mix(dim.value))
    place()
  }

  private fun mix(k: Float): Int {
    fun part(shiftBits: Int) = ((BACKGROUND shr shiftBits and 0xFF) * (1 - k)).toInt() shl shiftBits
    return BLACK or part(16) or part(8) or part(0)
  }

  private fun place() {
    val x = shift.first * density * dim.value
    val y = shift.second * density * dim.value - pulled.value
    parts.forEach {
      it.translationX = x
      it.translationY = y
    }
  }

  private fun dp(value: Float) = value * density
  private fun px(value: Float) = Math.round(value * density)

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) =
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    val w = r - l
    val h = b - t
    val at = LockLayout.of(
      w / density, h / density, insets.left / density, insets.top / density,
      insets.right / density, insets.bottom / density, time.digitCount
    )
    val left = px(at.left)
    val right = px(at.left + at.width)
    time.size = dp(at.digit)
    time.put(left, px(at.time), right, px(at.time + at.digit * LockTime.HEIGHT))
    clock.put(left, px(at.clock), right, px(at.clock + 20))
    track.put(left, px(at.track - LockTrack.LOCO), right, px(at.track + LockTrack.BAR))
    info.put(left, px(at.info - 4), right, px(at.info + 28))
    handle.put(w / 2 - px(60f), h - px(36f), w / 2 + px(60f), h)

    val top = px(at.controls)
    val bottom = top + px(LockLayout.CONTROLS)
    val gap = px(12f)
    val round = bottom - top
    primary.shown(primary.control != null)
    secondary.shown(secondary.control != null)
    stop.shown(stop.control != null)
    when {
      stop.control != null -> {
        primary.put(left, top, right - round - gap, bottom)
        stop.put(right - round, top, right, bottom)
      }
      primary.control != null && secondary.control != null -> {
        val middle = (left + right) / 2
        primary.put(left, top, middle - gap / 2, bottom)
        secondary.put(middle + gap / 2, top, right, bottom)
      }
      primary.control != null -> primary.put(left, top, right, bottom)
      secondary.control != null -> secondary.put(left, top, right, bottom)
    }
    val fit = minOf(primary.neededFit(), secondary.neededFit())
    primary.fit = fit
    secondary.fit = fit
  }

  /** Without a control it takes no room, so it can't be touched or read out either. */
  private fun LockButton.shown(yes: Boolean) {
    if (!yes) put(0, 0, 0, 0)
    importantForAccessibility = if (yes) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO
    isFocusable = yes
  }

  private fun View.put(l: Int, t: Int, r: Int, b: Int) {
    measure(MeasureSpec.makeMeasureSpec(r - l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(b - t, MeasureSpec.EXACTLY))
    layout(l, t, r, b)
  }

  companion object {
    private const val BACKGROUND = 0xFF0A0A0C.toInt()
    private const val BLACK = 0xFF000000.toInt()
    const val SECOND_TAP_MS = 600L
    const val HINT_MS = 1_600L
  }
}

/** The time of day on the desk, where the status bar is gone. */
@SuppressLint("ViewConstructor")
internal class LockClock(context: Context) : LockPart(context) {
  private val paint = LockFonts.paint(context, 500)
  private var text = ""

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  fun show(next: String) {
    if (next == text) return
    text = next
    invalidate()
  }

  override fun onDraw(canvas: Canvas) = with(LockColors) {
    if (dim == 0f) return
    paint.textSize = dp(20f)
    paint.color = FOREGROUND.faded(.42f * dim)
    canvas.drawText(text, 0f, baseline(paint, 0f, height.toFloat()), paint)
  }
}
