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
