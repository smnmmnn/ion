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
        // Call mode: the mic is open and the press arrives as the mute gesture, not a media key.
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
        #expect(f.judge(.play, at: t0.addingTimeInterval(107)) == .press)
    }
}
