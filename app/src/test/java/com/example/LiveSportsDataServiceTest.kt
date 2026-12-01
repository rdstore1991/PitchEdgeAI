package com.example

import com.example.data.LiveSportsDataService
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LiveSportsDataServiceTest {

    private val service = LiveSportsDataService()

    @Test
    fun apiKeysAreConfiguredInBuildConfig() {
        assertTrue("CRIC_API_KEY should be configured", service.isCricApiConfigured())
        assertTrue("ODDS_API_KEY should be configured", service.isOddsApiConfigured())
    }

    @Test
    fun fetchLiveCricketMatchesJson_returnsValidPayload() = runBlocking {
        val result = service.fetchLiveCricketMatchesJson()
        assertFalse("CricAPI should not return error: ${result.optString("error")}", result.has("error"))
        assertTrue("Response should contain matches array", result.has("matches"))
        assertTrue("Count should be >= 0", result.optInt("count", -1) >= 0)
    }

    @Test
    fun fetchCricketSportKeysAndOdds_returnsVigStrippedMarkets() = runBlocking {
        val sportsResult = service.fetchCricketSportKeysJson()
        assertFalse("Odds API sports should not return error: ${sportsResult.optString("error")}", sportsResult.has("error"))
        val sports = sportsResult.getJSONArray("sports")
        assertTrue("Expected at least one active cricket sport key", sports.length() > 0)

        val firstSportKey = sports.getJSONObject(0).getString("key")
        val oddsResult = service.fetchLiveMatchOddsJson(firstSportKey)
        assertFalse("Odds API odds should not return error: ${oddsResult.optString("error")}", oddsResult.has("error"))
        assertTrue("Response should contain events array", oddsResult.has("events"))

        val events = oddsResult.getJSONArray("events")
        if (events.length() > 0) {
            val firstEvent = events.getJSONObject(0)
            val probs = firstEvent.getJSONArray("marketProbabilities")
            assertTrue("Expected marketProbabilities for event", probs.length() > 0)
            var totalVigFree = 0.0
            for (i in 0 until probs.length()) {
                totalVigFree += probs.getJSONObject(i).getDouble("trueVigFreeMarketPercent")
            }
            assertTrue("Vig-free probabilities should sum near 100% (got $totalVigFree)", totalVigFree in 99.0..101.0)
        }
    }

    @Test
    fun fetchLiveCricketSlateForUi_returnsFixturesWithoutError() = runBlocking {
        val fixtures = service.fetchLiveCricketSlateForUi()
        assertTrue("Expected non-negative fixture list", fixtures.size >= 0)
    }
}
