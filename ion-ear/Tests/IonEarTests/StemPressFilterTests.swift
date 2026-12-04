import Foundation
import Testing
@testable import IonEar

@Suite struct StemPressFilterTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 1_000)

    func activated() -> StemPressFilter {
        var f = StemPressFilter()
        f.activated(at: t0)
        return f
    }

    @Test func ignoresTheEventMacOSSendsRightAfterConnecting() {
        var f = activated()
        #expect(f.judge(.play, at: t0.addingTimeInterval(1)) == .connecting)
        #expect(f.judge(.mute, at: t0.addingTimeInterval(5.9)) == .connecting)
    }

    @Test func aMuteGestureCountsAsAPress() {
        var f = activated()
        #expect(f.judge(.mute, at: t0.addingTimeInterval(30)) == .press)
        #expect(f.judge(.unmute, at: t0.addingTimeInterval(40)) == .press)
    }

    @Test func aMediaKeyCountsAsAPress() {
        var f = activated()
        #expect(f.judge(.playPause, at: t0.addingTimeInterval(30)) == .press)
    }

    @Test func onePressThroughTwoPathsCountsOnce() {
        var f = activated()
        #expect(f.judge(.mute, at: t0.addingTimeInterval(30)) == .press)
        #expect(f.judge(.pause, at: t0.addingTimeInterval(30.2)) == .duplicate)
        #expect(f.judge(.playPause, at: t0.addingTimeInterval(31)) == .press)
    }

    @Test func reconnectingStartsANewGracePeriod() {
        var f = activated()
        #expect(f.judge(.mute, at: t0.addingTimeInterval(30)) == .press)
        f.activated(at: t0.addingTimeInterval(100))
        #expect(f.judge(.play, at: t0.addingTimeInterval(101)) == .connecting)
        #expect(f.judge(.play, at: t0.addingTimeInterval(111)) == .press)
    }

    @Test func thePauseMacOSSendsSevenOrEightSecondsAfterConnectingIsStillIgnored() {
        var f = activated()
        #expect(f.judge(.pause, at: t0.addingTimeInterval(8)) == .connecting)
        #expect(f.judge(.pause, at: t0.addingTimeInterval(10.5)) == .press)
    }
}

@Suite struct SilentPressWindowsTests {
    let t0 = Date(timeIntervalSinceReferenceDate: 1_000)

    @Test func twoPressOpenedConversationsWithNothingSaidTurnMediaPressesOff() {
        var w = SilentPressWindows()
        let first = w.closed(openedByPress: true, userSpoke: false, at: t0)
        let second = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(13))
        let third = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(26))
        #expect(!first)
        #expect(second)
        #expect(!third, "reported once")
        #expect(w.mediaKeysOff)
    }

    @Test func speakingOrAnotherWayOfOpeningResetsTheCount() {
        var w = SilentPressWindows()
        _ = w.closed(openedByPress: true, userSpoke: false, at: t0)
        _ = w.closed(openedByPress: true, userSpoke: true, at: t0.addingTimeInterval(10))
        let afterSpeaking = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(20))
        _ = w.closed(openedByPress: false, userSpoke: false, at: t0.addingTimeInterval(30))
        let afterWake = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(40))
        #expect(!afterSpeaking)
        #expect(!afterWake)
        #expect(!w.mediaKeysOff)
    }

    @Test func twoSilentPressesFarApartAreJustTheUserChangingTheirMind() {
        var w = SilentPressWindows()
        _ = w.closed(openedByPress: true, userSpoke: false, at: t0)
        let later = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(300))
        #expect(!later)
        #expect(!w.mediaKeysOff)
    }

    @Test func reconnectingTheAirPodsTurnsMediaPressesBackOn() {
        var w = SilentPressWindows()
        _ = w.closed(openedByPress: true, userSpoke: false, at: t0)
        _ = w.closed(openedByPress: true, userSpoke: false, at: t0.addingTimeInterval(10))
        #expect(w.mediaKeysOff)
        w.reset()
        #expect(!w.mediaKeysOff)
    }
}
