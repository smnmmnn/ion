import Dispatch
import Testing
@testable import IonEar

@Suite struct MicUseDebounceTests {
    @Test func stepsAsideOnlyOnceAnotherAppHasHeldTheMicForTwoChecks() {
        var d = MicUseDebounce()
        #expect(d.observe(othersUsing: true) == nil)
        #expect(d.observe(othersUsing: true) == true)
        #expect(d.taken)
        #expect(d.observe(othersUsing: true) == nil)
    }

    @Test func anAppAlreadyOnTheMicWhenIonWouldStartCountsAtOnceAndNeedsThreeFreeChecksToClear() {
        var d = MicUseDebounce()
        d.assumeTaken()
        #expect(d.taken)
        #expect(d.observe(othersUsing: true) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: false) == false)
    }

    @Test func macOSBackgroundSpeechListenersDontCountButCallsDo() {
        #expect(!MicUsers.counts("com.apple.CoreSpeech"))
        #expect(!MicUsers.counts("com.apple.accessibility.heard"))
        #expect(MicUsers.counts("com.google.Chrome.helper"))
        #expect(MicUsers.counts("com.apple.FaceTime"))
        #expect(MicUsers.counts("com.apple.avconferenced"))
    }

    @Test func theMicCheckRunsOffTheMainThreadAsTheEarCallsIt() async {
        let names = await withCheckedContinuation { done in
            DispatchQueue.global(qos: .utility).async { done.resume(returning: MicUsers.others()) }
        }
        #expect(!names.contains("com.apple.CoreSpeech"))
    }

    @Test func aOneCheckBlipDoesNothing() {
        var d = MicUseDebounce()
        #expect(d.observe(othersUsing: true) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: true) == nil)
        #expect(!d.taken)
    }

    @Test func comesBackOnlyAfterThreeFreeChecksSoACallThatReopensTheMicDoesNotBounceIon() {
        var d = MicUseDebounce()
        _ = d.observe(othersUsing: true)
        _ = d.observe(othersUsing: true)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: true) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: false) == nil)
        #expect(d.observe(othersUsing: false) == false)
        #expect(!d.taken)
    }
}
