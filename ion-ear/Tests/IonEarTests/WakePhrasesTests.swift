import Testing
@testable import IonEar

@Suite struct WakePhrasesTests {
    let wake = WakePhrases(phrases: WakePhrases.standard, atPause: WakePhrases.standardAtPause)

    func spoken(_ text: String, from start: Double = 0.1) -> [HeardWord] {
        text.split(separator: " ").enumerated().map { i, word in
            HeardWord(text: String(word), start: start + Double(i) * 0.35, duration: 0.3)
        }
    }

    func spoken(_ first: String, thenQuietFor quiet: Double, _ second: String) -> [HeardWord] {
        let before = spoken(first)
        let end = before.last.map { $0.start + $0.duration } ?? 0
        return before + spoken(second, from: end + quiet)
    }

    @Test func theWakePhraseWakesAnywhereInWhatWasSaid() {
        #expect(wake.judge(spoken("so hey Ion what's on today")) == .phrase)
        #expect(wake.judge(spoken("OK, Ion.")) == .phrase)
    }

    @Test func heyIAmAtTheStartOfAnUtteranceWakesBecauseThatIsHowHeyIonIsOftenHeard() {
        #expect(wake.judge(spoken("Hey I am what's on my calendar")) == .startOfUtterance)
    }

    @Test func heyIAmInTheMiddleOfASentenceDoesNotWake() {
        #expect(wake.judge(spoken("and then hey I am going home")) == .none)
    }

    @Test func heyIThinkDoesNotWake() {
        #expect(wake.judge(spoken("hey I think we should go")) == .none)
    }

    @Test func aGreetingAfterNearlyASecondOfQuietCountsAsTheStartOfAnUtterance() {
        #expect(wake.judge(spoken("that's all", thenQuietFor: 0.85, "hey I am what's next")) == .startOfUtterance)
        #expect(wake.judge(spoken("that's all", thenQuietFor: 0.6, "hey I am what's next")) == .none)
    }

    @Test func heyIAloneWakesOnlyOnceNothingMoreIsSaidForSevenTenthsOfASecond() {
        #expect(wake.judge(spoken("hey I")) == .ifQuietFor(0.7))
        #expect(wake.judge(spoken("hey I think")) == .none)
    }
}

@Suite struct WakeTranscriptLogTests {
    @Test func whatWasSaidNearTheUserIsNotLoggedUnlessAskedFor() {
        var log = WakeTranscriptLog(enabled: false)
        #expect(log.line(for: "my bank PIN is one two three four") == nil)
    }

    @Test func whenAskedForOnlyTheLastSixWordsAreLoggedOnce() {
        var log = WakeTranscriptLog(enabled: true)
        let first = log.line(for: "my bank PIN is one two three four")
        let again = log.line(for: "my bank PIN is one two three four")
        let next = log.line(for: "my bank PIN is one two three four five")
        #expect(first == "PIN is one two three four")
        #expect(again == nil)
        #expect(next == "is one two three four five")
    }
}
