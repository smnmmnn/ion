import Testing
@testable import IonEar

@Suite struct HintEchoTests {
    @Test func dropsTheHintComingBackAsTheUsersWords() {
        #expect(HintEcho.matches("Someone talking to Ion, their voice assistant, mostly in English, sometimes German or Danish."))
        #expect(HintEcho.matches("Words they use: Ion, Claude, Codex"))
    }

    @Test func keepsWhatTheUserSaid() {
        #expect(!HintEcho.matches("What about the cursor task?"))
        #expect(!HintEcho.matches("Ask Ion's voice assistant thread to check my mail"))
    }
}
