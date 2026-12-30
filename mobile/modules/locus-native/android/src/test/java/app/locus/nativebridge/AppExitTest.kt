package app.locus.nativebridge

import android.app.ActivityManager
import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowActivityManager.ApplicationExitInfoBuilder

@RunWith(RobolectricTestRunner::class)
class AppExitTest {
  private val app = ApplicationProvider.getApplicationContext<Application>()
  private val manager = app.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager

  private fun closed(atMs: Long, process: String = app.packageName) =
    shadowOf(manager).addApplicationExitInfo(
      ApplicationExitInfoBuilder.newBuilder().setProcessName(process).setTimestamp(atMs).build()
    )

  @Test
  fun nobodyKnows() {
    assertNull(AppExit.firstSince(app, 1_000))
    closed(900)
    assertNull("that was before", AppExit.firstSince(app, 1_000))
  }

  @Test
  fun theFirstTimeCounts() {
    closed(900)
    closed(2_000)
    closed(5_000)
    assertEquals(2_000L, AppExit.firstSince(app, 1_000))
  }

  @Test
  fun anotherProcessOfTheAppIsNotTheTimer() {
    closed(2_000, app.packageName + ":other")
    assertNull(AppExit.firstSince(app, 1_000))
  }

  @Test
  fun turningThePhoneOffCountsToo() {
    AppExit.phoneTurnsOff(app, 3_000)
    assertEquals(3_000L, AppExit.firstSince(app, 1_000))
    assertNull(AppExit.firstSince(app, 3_001))
    closed(2_000)
    assertEquals(2_000L, AppExit.firstSince(app, 1_000))
  }
}
