package app.locus.nativebridge

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Loco for the full-screen timer, where the notification's pictures are too small. The same shapes
 * and numbers as `src/lib/bot.ts`, without its hops and laughs, so change them together.
 */
internal class LockLoco {
  /** How he holds himself. Everything between two poses is a pose too. */
  private class Pose(
    val pitch: Float = 0f,
    val roll: Float = 0f,
    val y: Float = 0f,
    val sx: Float = 1f,
    val sy: Float = 1f,
    val lookY: Float = 0f,
    val blink: Float = 0f,
    val glare: Float = 0f,
    val asleep: Float = 0f
  ) {
    fun towards(to: Pose, k: Float): Pose {
      fun mix(a: Float, b: Float) = a + (b - a) * k
      return Pose(
        mix(pitch, to.pitch), mix(roll, to.roll), mix(y, to.y), mix(sx, to.sx), mix(sy, to.sy),
        mix(lookY, to.lookY), mix(blink, to.blink), mix(glare, to.glare), mix(asleep, to.asleep)
      )
    }
  }

  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val eye = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    color = INK
  }
  private val path = Path()

  /** Draws the whole [BOX] with its top left corner at 0, 0. He changes [from] one mood [to] another by [k]. */
  fun draw(canvas: Canvas, from: BotMood, to: BotMood, k: Float, blink: Float, alpha: Float) {
    val pose = poseOf(from).towards(poseOf(to), k)
    val colors = if (to == BotMood.ANGRY) RED else PEARL
    // Together, or the discs would show through each other
    val layer = if (alpha < 1f) canvas.saveLayerAlpha(0f, 0f, BOX, BOX, (alpha * 255).toInt()) else canvas.save()

    val lift = 50 * (1 - pose.sy)
    val ox = CENTER_X - sin(pose.roll) * lift
    val oy = CENTER_Y + pose.y + cos(pose.roll) * lift
    fun x(px: Float, py: Float) = ox + cos(pose.roll) * pose.sx * px - sin(pose.roll) * pose.sy * py
    fun y(px: Float, py: Float) = oy + sin(pose.roll) * pose.sx * px + cos(pose.roll) * pose.sy * py

    LAYERS.forEachIndexed { i, layerAt ->
      val z = -1 + 2f * layerAt / SLICES
      val scale = RIM + (1 - RIM) * sqrt((1 - z * z).coerceAtLeast(0f))
      val dy = -z * sin(pose.pitch) * HALF_DEPTH
      val high = cos(pose.pitch) * scale
      fun point(px: Float, py: Float, put: (Float, Float) -> Unit) =
        put(x(scale * px, high * py + dy), y(scale * px, high * py + dy))
      fun curve(ax: Float, ay: Float, bx: Float, by: Float, cx: Float, cy: Float) =
        point(ax, ay) { x1, y1 -> point(bx, by) { x2, y2 -> point(cx, cy) { x3, y3 -> path.cubicTo(x1, y1, x2, y2, x3, y3) } } }
      path.rewind()
      point(R, 0f, path::moveTo)
      curve(R, C, C, R, 0f, R)
      curve(-C, R, -R, C, -R, 0f)
      curve(-R, -C, -C, -R, 0f, -R)
      curve(C, -R, R, -C, R, 0f)
      path.close()
      fill.color = colors[i]
      canvas.drawPath(path, fill)
    }

    val open = 1 - pose.asleep
    val seen = (1 - maxOf(pose.blink, blink)).coerceIn(0f, 1f)
    val wide = open * seen
    val shut = open * (1 - seen)
    val halfWidth = wide * 0.01f + shut * 5.4f + pose.asleep * 6
    val ends = wide * 1.1f + shut * 0.6f + pose.asleep * -0.9f
    val middle = wide * -3.3f + shut * 0.6f + pose.asleep * 6.4f
    val width = wide * 12.6f + shut * 2.8f + pose.asleep * 4
    for (side in intArrayOf(-1, 1)) {
      val across = asin(side * EYE_GAP / 2 / FACE)
      val up = asin((-(1 + pose.lookY * (wide + 0.5f * shut)) / FACE).coerceIn(-1f, 1f)) + pose.pitch
      val squashX = cos(across)
      val squashY = cos(up)
      fun px(v: Float) = FACE_SCALE * (squashX * v + FACE * sin(across) * cos(up))
      fun py(v: Float) = FACE_SCALE * (squashY * v - FACE * sin(up))
      path.rewind()
      path.moveTo(x(px(-halfWidth), py(ends)), y(px(-halfWidth), py(ends)))
      path.quadTo(x(px(0f), py(middle)), y(px(0f), py(middle)), x(px(halfWidth), py(ends)), y(px(halfWidth), py(ends)))
      eye.strokeWidth = width * FACE_SCALE * sqrt(squashX * squashY)
      canvas.drawPath(path, eye)
      if (pose.glare > 0.01f) {
        // Covers the top of the eye, lower towards the nose
        val inner = -7.4f + 9.8f * pose.glare
        val outer = -7.4f + 0.3f * pose.glare
        path.rewind()
        path.moveTo(x(px(-9f * side), py(-10f)), y(px(-9f * side), py(-10f)))
        path.lineTo(x(px(9f * side), py(-10f)), y(px(9f * side), py(-10f)))
        path.lineTo(x(px(9f * side), py(outer)), y(px(9f * side), py(outer)))
        path.lineTo(x(px(-9f * side), py(inner)), y(px(-9f * side), py(inner)))
        path.close()
        fill.color = colors.last()
        canvas.drawPath(path, fill)
      }
    }
    canvas.restoreToCount(layer)
  }

  companion object {
    /** He is drawn in a square this wide and stands [FEET] down in it. */
    const val BOX = 150f
    const val FEET = 127f

    private const val CENTER_X = 75f
    private const val CENTER_Y = 85f
    private const val R = 42f
    private const val C = 0.5523f * R
    private const val SLICES = 16
    private val LAYERS = intArrayOf(0, 3, 6, 9, 12, 15, 16)
    private const val HALF_DEPTH = 15 * 0.65f
    private const val RIM = 0.95f
    private const val EYE_GAP = 25f
    private const val FACE = 30f
    private const val FACE_SCALE = 1.28f

    private const val INK = 0xFF1E1A33.toInt()

    /** `botColors` of the pearl and of --color-distract, back to front. */
    private val PEARL = layers(0xFFB3C1E6.toInt(), 0xFFCCD5ED.toInt(), 0xFFD8DEF0.toInt())
    private val RED = layers(0xFFFA3339.toInt(), 0xFFF95559.toInt(), 0xFFF86569.toInt())

    private fun layers(back: Int, middle: Int, front: Int) = intArrayOf(back, back, back, middle, middle, back, front)

    private val AWAKE = Pose()
    private val RESTING = Pose(pitch = -0.279f, roll = 0.105f, y = 3f, lookY = 1f, asleep = 1f)
    private val ANGRY = Pose(pitch = -0.2f, sx = 1.06f, sy = 0.95f, lookY = -1.2f, blink = 0.12f, glare = 1f)

    private fun poseOf(mood: BotMood) = when (mood) {
      BotMood.AWAKE -> AWAKE
      BotMood.RESTING -> RESTING
      BotMood.ANGRY -> ANGRY
    }
  }
}
