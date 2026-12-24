package app.locus.nativebridge

import androidx.annotation.DrawableRes

/**
 * What the bot is doing on the timer notification. As on the desktop pill, it is awake while you
 * focus and dozes on a break. The pictures come from scripts/bot-icons.mjs.
 */
internal enum class BotMood(@DrawableRes val statusIcon: Int, @DrawableRes val picture: Int) {
  AWAKE(R.drawable.ic_stat_bot_awake, R.drawable.bot_awake),
  RESTING(R.drawable.ic_stat_bot_resting, R.drawable.bot_resting),
  ANGRY(R.drawable.ic_stat_bot_angry, R.drawable.bot_angry);

  companion object {
    fun of(name: String?): BotMood? = entries.find { it.name.equals(name, ignoreCase = true) }
  }
}
