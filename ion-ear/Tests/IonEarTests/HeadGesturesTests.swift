import Foundation
import Testing
@testable import IonEar

@Suite struct HeadSwingsTests {
    let rate = 50.0

    func motion(_ directions: [Double], peak: Double, quietBetween: TimeInterval = 0) -> [Double] {
        var out: [Double] = []
        for (i, direction) in directions.enumerated() {
            if i > 0 { out += Array(repeating: 0, count: Int(quietBetween * rate)) }
            out += (1..<10).map { direction * peak * sin(Double.pi * Double($0) / 10) }
        }
        return out
    }

    func gesture(pitch: [Double] = [], yaw: [Double] = []) -> HeadSwings.Gesture? {
        var swings = HeadSwings()
        for i in 0..<max(pitch.count, yaw.count) {
            let p = i < pitch.count ? pitch[i] : 0
            let y = i < yaw.count ? yaw[i] : 0
            if let g = swings.rotation(at: Double(i) / rate, pitchRate: p, yawRate: y) { return g }
        }
        return nil
    }

    @Test func twoPitchSwingsAreANod() {
        #expect(gesture(pitch: motion([1, -1], peak: 2.5)) == .nod)
    }

    @Test func threeYawSwingsAreAShake() {
        #expect(gesture(yaw: motion([1, -1, 1], peak: 2.5)) == .shake)
    }

    @Test func swingsUnderOnePointEightRadiansASecondAreOrdinaryHeadTurnsAndDontFire() {
        #expect(gesture(pitch: motion([1, -1, 1, -1], peak: 1.7)) == nil)
        #expect(gesture(yaw: motion([1, -1, 1, -1], peak: 1.7)) == nil)
    }

    @Test func lookingAsideAndBackIsNotAShake() {
        #expect(gesture(yaw: motion([1], peak: 2.5)) == nil)
        #expect(gesture(yaw: motion([1, -1], peak: 2.5)) == nil)
    }

    @Test func swingsSpreadOverMoreThanTheWindowDontAddUp() {
        #expect(gesture(yaw: motion([1, -1, 1], peak: 2.5, quietBetween: 0.8)) == nil)
    }

    @Test func aDiagonalMovementIsNeither() {
        let both = motion([1, -1, 1], peak: 2.5)
        #expect(gesture(pitch: both, yaw: both) == nil)
    }
}

@Suite struct DecisionGesturesTests {
    @Test func gesturesArmOnceTheDecisionHasBeenSpokenAndOnlyThen() {
        var d = DecisionGestures()
        let beforeAnyDecision = d.playbackEnded()
        d.announced(decision: true)
        let afterTheDecision = d.playbackEnded()
        let afterTheNextReply = d.playbackEnded()
        #expect(beforeAnyDecision == nil)
        #expect(afterTheDecision == 25)
        #expect(afterTheNextReply == nil)
    }

    @Test func anUpdateThatAsksNothingDoesNotArmGestures() {
        var d = DecisionGestures()
        d.announced(decision: false)
        let armed = d.playbackEnded()
        #expect(armed == nil)
    }

    @Test func aGestureIsHeldForASecondAndAHalfAndDroppedIfTheUserStartsSpeaking() {
        var d = DecisionGestures()
        d.detected(.nod)
        let dropped = d.userStartedSpeaking()
        let sent = d.holdEnded()
        #expect(d.holdFor == 1.5)
        #expect(dropped == .nod)
        #expect(sent == nil)
    }

    @Test func aGestureStillHeldWhenTheHoldEndsIsSent() {
        var d = DecisionGestures()
        d.detected(.nod)
        d.detected(.shake)
        let sent = d.holdEnded()
        let dropped = d.userStartedSpeaking()
        #expect(sent == .shake)
        #expect(dropped == nil)
    }
}
