package app.locus.nativebridge

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import java.io.File

/** Draws a view to build/lock-pictures, to look at. */
internal fun View.picture(name: String, widthPx: Int, heightPx: Int? = null): Bitmap {
  val height =
    if (heightPx == null) View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    else View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY)
  measure(View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY), height)
  layout(0, 0, measuredWidth, measuredHeight)
  val bitmap = Bitmap.createBitmap(measuredWidth, measuredHeight.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
  draw(Canvas(bitmap))
  val dir = File(System.getProperty("lock.pictures") ?: "build/lock-pictures").apply { mkdirs() }
  File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
  return bitmap
}
