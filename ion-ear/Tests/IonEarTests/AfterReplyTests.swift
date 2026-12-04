import Testing
@testable import IonEar

@Suite struct AfterReplyTests {
    @Test(arguments: [AfterReply.Action.endConversation, .resetSession])
    func runsOnlyOnceTheReplyAfterTheRequestHasFinishedPlaying(_ action: AfterReply.Action) {
        var a = AfterReply()
        a.requested(action)
        let beforeTheReply = a.due(playing: false, callsPending: false)
        a.replyFinished()
        let whilePlaying = a.due(playing: true, callsPending: false)
        let afterPlaying = a.due(playing: false, callsPending: false)
        let again = a.due(playing: false, callsPending: false)
        #expect(beforeTheReply == nil)
        #expect(whilePlaying == nil)
        #expect(afterPlaying == action)
        #expect(again == nil)
    }

    @Test func waitsForToolCallsStillRunning() {
        var a = AfterReply()
        a.requested(.endConversation)
        a.replyFinished()
        let whileCallsRun = a.due(playing: false, callsPending: true)
        let afterwards = a.due(playing: false, callsPending: false)
        #expect(whileCallsRun == nil)
        #expect(afterwards == .endConversation)
    }

    @Test func aReplyThatFinishedBeforeTheRequestDoesNotCount() {
        var a = AfterReply()
        a.replyFinished()
        a.requested(.endConversation)
        let due = a.due(playing: false, callsPending: false)
        #expect(due == nil)
    }

    @Test func closingTheConversationDropsIt() {
        var a = AfterReply()
        a.requested(.resetSession)
        a.replyFinished()
        a.clear()
        let due = a.due(playing: false, callsPending: false)
        #expect(due == nil)
    }

    @Test func afterAnIonCoreRestartTheVoiceSessionIsRefreshedAtOnceWhenNothingIsGoingOn() {
        var a = AfterReply()
        let now = a.refreshNowAfterCoreRestart(playing: false, callsPending: false, userSpeaking: false)
        let later = a.due(playing: false, callsPending: false)
        #expect(now)
        #expect(later == nil)
    }

    @Test(arguments: [(true, false), (false, true)])
    func afterAnIonCoreRestartMidReplyTheVoiceSessionIsRefreshedOnceTheReplyIsOver(playing: Bool, callsPending: Bool) {
        var a = AfterReply()
        let now = a.refreshNowAfterCoreRestart(playing: playing, callsPending: callsPending, userSpeaking: false)
        let whileBusy = a.due(playing: playing, callsPending: callsPending)
        let afterwards = a.due(playing: false, callsPending: false)
        #expect(!now)
        #expect(whileBusy == nil)
        #expect(afterwards == .resetSession)
    }

    @Test func afterAnIonCoreRestartWhileTheUserSpeaksTheVoiceSessionIsRefreshedAfterIonAnswers() {
        var a = AfterReply()
        let now = a.refreshNowAfterCoreRestart(playing: false, callsPending: false, userSpeaking: true)
        let whileAnswering = a.due(playing: true, callsPending: false)
        let afterwards = a.due(playing: false, callsPending: false)
        #expect(!now)
        #expect(whileAnswering == nil)
        #expect(afterwards == .resetSession)
    }
}
