import Foundation
import Testing
@testable import IonEar

@Suite struct SpeechPlayerTests {
    @Test func thePlayerHoldsTheOutputOnlyWhileItHasSomethingToSay() {
        let player = SpeechPlayer()
        #expect(!player.holdsOutput)
        player.enqueue(Data(count: 4_800))
        #expect(player.holdsOutput)
        player.release()
        #expect(!player.holdsOutput, "an idle output stream keeps the AirPods on the Mac, so the iPhone can't take them")
    }
}
