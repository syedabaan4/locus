package app.locus.nativebridge

import android.animation.ArgbEvaluator
import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.text.TextPaint
import android.text.TextUtils
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import app.locus.nativebridge.LockState.Kind
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sqrt

// The pieces of LockTimerView. Sizes are in dp, from notes/lockscreen-mockup.html.

/** The dark tokens of global.css. The view is dark in every theme, like the lock screen. */
internal object LockColors {
  const val FOREGROUND = 0xFFF5F5F6.toInt()
  const val MUTED = 0xFF9C9EA5.toInt()
  const val SECONDARY = 0xFF202023.toInt()
  const val ON_LIGHT = 0xFF18181B.toInt()
  const val FOCUS = 0xFF44D89F.toInt()
  const val BREAK = 0xFF68C8F4.toInt()
  const val OVERTIME = 0xFFFAC053.toInt()

  fun time(kind: Kind) = when (kind) {
    Kind.FOCUS, Kind.BREAK_OVER -> FOREGROUND
    Kind.FLOW -> FOCUS
    Kind.BREAK -> BREAK
    Kind.OVERTIME -> OVERTIME
    Kind.PAUSED, Kind.BREAK_PAUSED, Kind.AWAY, Kind.ENDED -> MUTED
  }

  fun bar(kind: Kind) = when (kind) {
    Kind.FOCUS, Kind.FLOW -> FOCUS
    Kind.BREAK, Kind.BREAK_OVER -> BREAK
    Kind.OVERTIME -> OVERTIME
    Kind.PAUSED, Kind.BREAK_PAUSED, Kind.AWAY, Kind.ENDED -> MUTED
  }

  fun Int.faded(alpha: Float) = (this and 0xFFFFFF) or (((this ushr 24) * alpha.coerceIn(0f, 1f)).toInt() shl 24)
}

/** Geist, which the app embeds for its own screens. */
internal object LockFonts {
  /** Replaced in tests, which run without the app's resources. */
  var load: (Context, String) -> Typeface? = { context, name ->
    @SuppressLint("DiscouragedApi") // The fonts belong to the app, which this module can't refer to
    val id = context.resources.getIdentifier(name, "font", context.packageName)
    if (id != 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.resources.getFont(id) else null
  }

  private val loaded = HashMap<Int, Typeface>()

  fun get(context: Context, weight: Int): Typeface = loaded.getOrPut(weight) {
    val name = when (weight) {
      400 -> "geist_400regular"
      500 -> "geist_500medium"
      else -> "geist_600semi_bold"
    }
    try {
      load(context, name)
    } catch (_: Exception) {
      null
    } ?: Typeface.create(if (weight == 400) "sans-serif" else "sans-serif-medium", Typeface.NORMAL)
  }

  fun paint(context: Context, weight: Int) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = get(context, weight)
    fontFeatureSettings = "tnum"
  }
}

/** False when "Remove animations" is on. */
internal fun animationsOn(context: Context): Boolean =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ValueAnimator.areAnimatorsEnabled()
  else Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f

/** A number that glides to where it should be. [finish] always leaves it there. */
internal class Eased(
  private val context: Context,
  private val durationMs: Long,
  private val curve: TimeInterpolator,
  start: Float,
  private val changed: () -> Unit
) {
  var value = start
    private set
  private var target = start
  private var animator: ValueAnimator? = null

  fun to(next: Float, animate: Boolean) {
    if (next == target && (animate || value == next)) return
    target = next
    animator?.cancel()
    animator = null
    if (!animate || !animationsOn(context)) {
      value = next
      return changed()
    }
    animator = ValueAnimator.ofFloat(value, next).apply {
      duration = durationMs
      interpolator = curve
      addUpdateListener {
        value = it.animatedValue as Float
        changed()
      }
      start()
    }
  }

  /** From 0 to 1, for something that has just changed. */
  fun restart(animate: Boolean) {
    to(0f, animate = false)
    to(1f, animate)
  }

  fun finish() = to(target, animate = false)
}

internal val EASE_OUT = PathInterpolator(.2f, .8f, .2f, 1f)
internal val EASE_MOVE = PathInterpolator(.33f, 1f, .68f, 1f)
internal val EASE_FADE = PathInterpolator(.25f, .1f, .25f, 1f)

internal abstract class LockPart(context: Context) : View(context) {
  protected val density = resources.displayMetrics.density
  protected fun dp(value: Float) = value * density

  /** 0 is lit, 1 is the desk view. */
  var dim = 0f
    set(value) {
      if (field == value) return
      field = value
      onDim()
    }

  protected open fun onDim() = invalidate()

  /** Ends whatever moves, for when nobody is looking. */
  open fun rest() = Unit

  protected fun baseline(paint: Paint, top: Float, lineHeight: Float): Float {
    val m = paint.fontMetrics
    return top + (lineHeight - (m.descent - m.ascent)) / 2 - m.ascent
  }
}

/** The minutes over the seconds. On the desk only the minutes stay, with words under them. */
@SuppressLint("ViewConstructor")
internal class LockTime(context: Context) : LockPart(context) {
  private val digits = LockFonts.paint(context, 600)
  private val words = LockFonts.paint(context, 500).apply { letterSpacing = -.02f }
  private val slide = Eased(context, 220, EASE_OUT, 1f) { invalidate() }
  private val fade = Eased(context, 300, EASE_FADE, 1f) { invalidate() }
  private var minutes = ""
  private var oldMinutes = ""
  private var seconds = ""
  private var unit = ""
  private var color = 0
  private var oldColor = 0

  /** Font size of the digits, in px. */
  var size = 0f
    set(value) {
      field = value
      invalidate()
    }

  /** What a screen reader says. Worked out when it asks, so it isn't read out every second. */
  var describe: () -> CharSequence = { "" }
  /** Set on the desk, where a tap brings the buttons back. */
  var onWake: (() -> Unit)? = null

  fun show(state: LockState, nowMs: Long, animate: Boolean) {
    val total = state.seconds(nowMs)
    val nextMinutes = (total / 60).toString().padStart(2, '0')
    val nextSeconds = (total % 60).toString().padStart(2, '0')
    val nextUnit = unit(state, total)
    val nextColor = LockColors.time(state.kind)
    if (nextMinutes == minutes && nextSeconds == seconds && nextUnit == unit && nextColor == color) return
    if (nextMinutes != minutes) {
      // Another number of digits is another size, so there is nothing to slide
      val slides = animate && nextMinutes.length == minutes.length
      oldMinutes = minutes
      minutes = nextMinutes
      slide.restart(slides)
    }
    if (nextColor != color) {
      oldColor = if (color == 0) nextColor else mixed()
      color = nextColor
      fade.restart(animate)
    }
    seconds = nextSeconds
    unit = nextUnit
    invalidate()
  }

  val digitCount get() = minutes.length.coerceAtLeast(2)

  override fun rest() {
    slide.finish()
    fade.finish()
  }

  private fun mixed() = MIX.evaluate(fade.value, oldColor, color) as Int

  override fun onDraw(canvas: Canvas) = with(LockColors) {
    digits.textSize = size
    val line = LINE * size
    val ink = mixed()
    val full = 1 - .45f * dim
    val top = baseline(digits, 0f, line)
    val k = slide.value
    minutes.forEachIndexed { i, c ->
      val old = oldMinutes.getOrNull(i)
      if (k >= 1f || old == null || old == c) return@forEachIndexed digit(canvas, c, i, top, ink.faded(full))
      digit(canvas, old, i, top + .16f * line * k, ink.faded(full * (1 - k)))
      digit(canvas, c, i, top - .16f * line * (1 - k), ink.faded(full * k))
    }
    val lower = line + GAP / 300 * size
    if (dim < 1f) seconds.forEachIndexed { i, c -> digit(canvas, c, i, lower + top, ink.faded(.4f * (1 - dim))) }
    if (dim > 0f) {
      words.textSize = dp(30f)
      words.textSize *= minOf(1f, width / words.measureText(unit))
      words.color = FOREGROUND.faded(.42f * dim)
      canvas.drawText(unit, 0f, baseline(words, lower + dp(4f), 1.1f * words.textSize), words)
    }
  }

  private fun digit(canvas: Canvas, c: Char, index: Int, y: Float, color: Int) {
    digits.color = color
    val step = digits.measureText("0") - .045f * size
    canvas.drawText(c.toString(), -.025f * size + index * step, y, digits)
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.contentDescription = describe()
    if (onWake != null) {
      info.isClickable = true
      info.addAction(AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, "Show the buttons"))
    }
  }

  override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
    val wake = onWake
    if (action != AccessibilityNodeInfo.ACTION_CLICK || wake == null) return super.performAccessibilityAction(action, arguments)
    wake()
    return true
  }

  companion object {
    private const val LINE = .76f
    private const val GAP = 22f
    private val MIX = ArgbEvaluator()

    /** How tall both lines are, for a font size of 1. */
    const val HEIGHT = 2 * LINE + GAP / 300

    fun unit(state: LockState, seconds: Int): String = when (state.kind) {
      Kind.FOCUS, Kind.BREAK -> if (seconds < 60) "Under a minute left" else "minutes left"
      Kind.FLOW -> "minutes"
      Kind.OVERTIME -> "minutes over"
      Kind.PAUSED, Kind.BREAK_PAUSED -> "Paused"
      Kind.BREAK_OVER -> "Break over"
      Kind.AWAY -> "Away"
      Kind.ENDED -> "Time is up"
    }
  }
}

/** The rounds as bars, with Loco standing where the current one has come to. */
@SuppressLint("ViewConstructor")
internal class LockTrack(context: Context) : LockPart(context) {
  private val loco = LockLoco()
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rect = RectF()
  private val clip = Path()
  private var state: LockState? = null
  private var fraction = 0f
  private var mood = BotMood.AWAKE
  private var oldMood = BotMood.AWAKE
  private val morph = Eased(context, 300, EASE_MOVE, 1f) { invalidate() }
  /** Which bar he stands on and how far along it, as one number, so that it survives a new width. */
  private val place = Eased(context, 420, EASE_MOVE, 0f) { invalidate() }
  private val blink = Eased(context, 200, LinearInterpolator(), 1f) { invalidate() }

  fun show(next: LockState, nowMs: Long, animate: Boolean) {
    val before = state
    if (next.mood != mood) {
      oldMood = mood
      mood = next.mood
      morph.restart(animate && before != null)
    }
    state = next
    val running = next.clock !is LockState.Clock.Still
    val was = fraction
    fraction = if (next.kind == Kind.BREAK_OVER) 0f else next.fraction(nowMs)
    val at = next.bar?.let { (it.index + fraction) / it.total } ?: 0f
    // A step too small to see is just taken; only a jump is worth moving for
    place.to(at, animate && before != null && abs(at - place.value) > .01f)
    // A sign of life, but only while the clock redraws every second anyway
    if (animate && running && dim == 0f && mood == BotMood.AWAKE && next.seconds(nowMs) % 11 == 5) blink.restart(true)
    // Breathing goes from one drawing to the next, so it's also set off again when the screen turns on
    if (was != fraction || before != next || next.kind == Kind.BREAK_OVER) invalidate()
  }

  override fun rest() {
    morph.finish()
    place.finish()
    blink.finish()
  }

  override fun onDraw(canvas: Canvas) = with(LockColors) {
    val state = state ?: return
    val barTop = height - dp(BAR)
    val fade = 1 - .5f * dim
    val bar = state.bar
    if (bar != null) {
      val gap = minOf(dp(GAP), width / (bar.total * 4f))
      val each = (width - gap * (bar.total - 1)) / bar.total
      for (i in 0 until bar.total) {
        val left = i * (each + gap)
        rect.set(left, barTop, left + each, height.toFloat())
        paint.color = 0xFFFFFFFF.toInt().faded(.12f * fade)
        val r = dp(BAR / 2)
        canvas.drawRoundRect(rect, r, r, paint)
        when {
          i < bar.index -> paint.color = FOREGROUND.faded(.7f * fade)
          i > bar.index -> continue
          state.kind == Kind.BREAK_OVER -> paint.color = BREAK.faded(breath() * fade)
          else -> {
            paint.color = bar(state.kind).faded(fade)
            // The end of the fill is round, and so is the start of the bar it fills
            clip.rewind()
            clip.addRoundRect(rect, r, r, Path.Direction.CW)
            canvas.save()
            canvas.clipPath(clip)
            rect.right = left + each * fraction
            canvas.drawRoundRect(rect, r, r, paint)
            canvas.restore()
            continue
          }
        }
        canvas.drawRoundRect(rect, r, r, paint)
      }
    }
    val x = if (bar == null) 0f else (standsAt(bar) - dp(LOCO / 2)).coerceIn(0f, width - dp(LOCO))
    val scale = dp(LOCO * 1.5f) / LockLoco.BOX
    canvas.save()
    canvas.translate(x - dp(LOCO * .25f), barTop - LockLoco.FEET * scale)
    canvas.scale(scale, scale)
    val b = blink.value
    loco.draw(canvas, oldMood, mood, morph.value, if (b < 1f) 1 - abs(2 * b - 1) else 0f, fade)
    canvas.restore()
  }

  private fun standsAt(bar: LockState.Bar): Float {
    val gap = minOf(dp(GAP), width / (bar.total * 4f))
    val each = (width - gap * (bar.total - 1)) / bar.total
    val along = place.value * bar.total
    val index = along.toInt().coerceAtMost(bar.total - 1)
    return index * (each + gap) + (along - index) * each
  }

  /** The next round waits, breathing slowly. The only thing here that moves without end. */
  private fun breath(): Float {
    if (!animationsOn(context)) return .5f
    // Drawing stops with the window, so this does too
    postInvalidateDelayed(FRAME_MS)
    val t = SystemClock.uptimeMillis() % BREATH_MS / BREATH_MS.toFloat()
    return .2f + .55f * (.5f - .5f * cos(2 * PI * t).toFloat())
  }

  companion object {
    const val LOCO = 52f
    const val BAR = 8f
    private const val GAP = 7f
    private const val BREATH_MS = 2_800L
    private const val FRAME_MS = 33L
  }
}

/** The task on the left, and when it ends or what is going on on the right. */
@SuppressLint("ViewConstructor")
internal class LockInfo(context: Context, private val textScale: Float) : LockPart(context) {
  private val label = LockFonts.paint(context, 400)
  private val meta = LockFonts.paint(context, 400)
  private var labelText = ""
  private var metaText = ""

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO // The time says all of it
  }

  fun show(newLabel: String, newMeta: String) {
    if (newLabel == labelText && newMeta == metaText) return
    labelText = newLabel
    metaText = newMeta
    invalidate()
  }

  override fun onDim() {
    alpha = 1 - dim
  }

  override fun onDraw(canvas: Canvas) {
    label.textSize = dp(17f) * textScale
    meta.textSize = label.textSize
    label.color = LockColors.FOREGROUND
    meta.color = LockColors.MUTED
    val y = baseline(label, 0f, height.toFloat())
    val gap = dp(16f)
    // It says why there are no buttons, so it's the task that gives way, and goes if only a stub is left
    val right = TextUtils.ellipsize(metaText, meta, width.toFloat(), TextUtils.TruncateAt.END).toString()
    val room = width - meta.measureText(right) - gap
    val alone = labelText.isEmpty() || (room < dp(56f) && label.measureText(labelText) > room)
    canvas.drawText(right, if (alone) 0f else room + gap, y, meta)
    if (alone) return
    canvas.drawText(TextUtils.ellipsize(labelText, label, room, TextUtils.TruncateAt.END).toString(), 0f, y, label)
  }
}

/** A button that belongs to the state it was drawn for: when that changes, the finger lets go of it. */
@SuppressLint("ViewConstructor")
internal abstract class LockButton(context: Context) : LockPart(context) {
  var control: LockState.Control? = null
    private set
  var onRun: (LockButton) -> Unit = {}
  /** Draws it fainter until then, to show that the tap arrived. */
  var busyUntilMs = 0L

  protected var held = false
    private set
  protected val fill = Paint(Paint.ANTI_ALIAS_FLAG)

  init {
    isClickable = true
    isFocusable = true
    accessibilityDelegate = object : AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = "android.widget.Button"
      }
    }
  }

  open fun bind(next: LockState.Control?) {
    control = next
    contentDescription = next?.label
    invalidate()
  }

  override fun onDim() {
    alpha = 1 - dim
    // Gone for a screen reader as well
    visibility = if (dim >= 1f) INVISIBLE else VISIBLE
  }

  fun letGo() {
    if (held) release()
  }

  protected open fun press() {
    held = true
    size(.975f)
    performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
    invalidate()
  }

  protected open fun release() {
    held = false
    size(1f)
    invalidate()
  }

  /** The finger came up, or slid off if not [inside]. */
  protected abstract fun lifted(inside: Boolean)

  private fun size(to: Float) {
    animate().cancel()
    if (animationsOn(context)) animate().scaleX(to).scaleY(to).setDuration(160).setInterpolator(EASE_OUT)
    else {
      scaleX = to
      scaleY = to
    }
  }

  override fun rest() {
    letGo()
    animate().cancel()
    scaleX = 1f
    scaleY = 1f
  }

  protected fun run() {
    if (control != null) onRun(this)
  }

  /** From a screen reader, a switch or a keyboard. Fingers go through [onTouchEvent]. */
  override fun performClick(): Boolean {
    super.performClick()
    run()
    return true
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> press()
      MotionEvent.ACTION_MOVE -> if (held && !inside(event)) lift(false)
      MotionEvent.ACTION_UP -> if (held) lift(inside(event))
      MotionEvent.ACTION_CANCEL -> letGo()
    }
    return true
  }

  private fun lift(inside: Boolean) {
    release()
    lifted(inside)
  }

  private fun inside(e: MotionEvent): Boolean {
    val slop = dp(12f)
    return e.x > -slop && e.y > -slop && e.x < width + slop && e.y < height + slop
  }

  protected fun busy(): Float {
    val left = busyUntilMs - SystemClock.uptimeMillis()
    if (left <= 0) return 1f
    postInvalidateDelayed(left + 1)
    return .55f
  }
}

@SuppressLint("ViewConstructor")
internal class LockPill(context: Context, private val textScale: Float) : LockButton(context) {
  private val text = LockFonts.paint(context, 500)
  private val rect = RectF()
  private var background = LockColors.SECONDARY
  private var icon: android.graphics.drawable.Drawable? = null

  /** Makes a long label smaller. Two pills side by side use the smaller one of theirs. */
  var fit = 1f
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  private val before get() = if (icon == null) 0f else dp(ICON + ICON_GAP)
  private val room get() = width - dp(if (icon == null) 24f else 32f) - before

  /** The [fit] its own label needs. */
  fun neededFit(): Float {
    text.textSize = dp(18f) * textScale
    return (room / text.measureText(control?.label ?: return 1f)).coerceIn(.6f, 1f)
  }

  /** [main] marks the one that carries on; the others are grey. */
  fun bind(next: LockState.Control?, main: Boolean) {
    background = when {
      next?.action == "start_break" -> LockColors.OVERTIME
      main && next?.action !in QUIET -> LockColors.FOREGROUND
      else -> LockColors.SECONDARY
    }
    text.color = if (background == LockColors.SECONDARY) LockColors.FOREGROUND else LockColors.ON_LIGHT
    icon = when (next?.action) {
      "pause" -> R.drawable.lock_full_pause
      "resume", "start_round" -> R.drawable.lock_full_play
      "start_break" -> R.drawable.lock_full_coffee
      "skip_break" -> R.drawable.lock_full_skip
      else -> null
    }?.let { context.getDrawable(it)?.mutate()?.apply { setTint(text.color) } }
    bind(next)
  }

  override fun lifted(inside: Boolean) {
    if (inside) run()
  }

  override fun onDraw(canvas: Canvas) = with(LockColors) {
    val label = control?.label ?: return
    val busy = busy()
    rect.set(0f, 0f, width.toFloat(), height.toFloat())
    fill.color = background
    canvas.drawRoundRect(rect, height / 2f, height / 2f, fill)
    val size = dp(ICON)
    text.textSize = dp(18f) * textScale * fit
    val shown = TextUtils.ellipsize(label, text, room, TextUtils.TruncateAt.END).toString()
    val left = (width - before - text.measureText(shown)) / 2
    icon?.let {
      val top = (height - size) / 2
      it.setBounds(left.toInt(), top.toInt(), (left + size).toInt(), (top + size).toInt())
      it.alpha = (255 * busy).toInt()
      it.draw(canvas)
    }
    val color = text.color
    text.color = color.faded(busy)
    canvas.drawText(shown, left + before, baseline(text, 0f, height.toFloat()), text)
    text.color = color
  }

  private companion object {
    val QUIET = setOf("pause", "skip_break")
    const val ICON = 22f
    const val ICON_GAP = 10f
  }
}

/** Ends the session, so it has to be held while the ring fills. A pocket can't do that. */
@SuppressLint("ViewConstructor")
internal class LockStop(context: Context) : LockButton(context) {
  private val icon = context.getDrawable(R.drawable.lock_full_stop)!!.mutate().apply { setTint(LockColors.FOREGROUND) }
  private val rect = RectF()
  private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeWidth = dp(3f)
    color = LockColors.FOREGROUND
  }
  private var since = 0L
  var onTooShort: () -> Unit = {}

  // On its own clock and not an animation's, which "Remove animations" would end at once
  private val done = Runnable {
    if (!held) return@Runnable
    letGo()
    performHapticFeedback(
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM
      else HapticFeedbackConstants.LONG_PRESS
    )
    run()
  }

  override fun press() {
    super.press()
    since = SystemClock.uptimeMillis()
    removeCallbacks(done)
    postDelayed(done, HOLD_MS)
  }

  override fun release() {
    super.release()
    removeCallbacks(done)
  }

  override fun lifted(inside: Boolean) = onTooShort()

  override fun onDraw(canvas: Canvas) {
    if (control == null) return
    val r = width / 2f
    fill.color = LockColors.SECONDARY
    canvas.drawCircle(r, height / 2f, r, fill)
    val inset = ((width - dp(22f)) / 2).toInt()
    icon.setBounds(inset, inset, width - inset, height - inset)
    icon.alpha = (255 * busy()).toInt()
    icon.draw(canvas)
    if (!held) return
    val edge = ring.strokeWidth / 2
    rect.set(edge, edge, width - edge, height - edge)
    val k = ((SystemClock.uptimeMillis() - since) / HOLD_MS.toFloat()).coerceIn(0f, 1f)
    canvas.drawArc(rect, -90f, 360 * k, false, ring)
    if (k < 1f) postInvalidateOnAnimation()
  }

  companion object {
    const val HOLD_MS = 800L
  }
}

/** The line at the bottom: swipe up, or tap it, to unlock. */
@SuppressLint("ViewConstructor")
internal class LockHandle(context: Context) : LockPart(context) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = LockColors.FOREGROUND }

  init {
    isClickable = true
    contentDescription = "Show lock screen"
  }

  override fun onDim() {
    alpha = 1 - dim
    visibility = if (dim >= 1f) INVISIBLE else VISIBLE
  }

  override fun onDraw(canvas: Canvas) {
    val w = dp(48f)
    val h = dp(4f)
    val left = (width - w) / 2
    val bottom = height - dp(11f)
    canvas.drawRoundRect(left, bottom - h, left + w, bottom, h / 2, h / 2, paint)
  }
}
