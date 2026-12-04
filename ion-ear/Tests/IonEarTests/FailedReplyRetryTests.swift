import Testing
@testable import IonEar

@Suite struct FailedReplyRetryTests {
    enum Reply { case failed, completed, cancelled, incomplete, failedWithToolCalls, failedWhileTheUserSpeaks }

    func retries(_ replies: [Reply]) -> [Bool] {
        var r = FailedReplyRetry()
        return replies.map { reply in
            switch reply {
            case .failed: r.shouldRetry(status: "failed", hadToolCalls: false, userSpeaking: false)
            case .completed: r.shouldRetry(status: "completed", hadToolCalls: false, userSpeaking: false)
            case .cancelled: r.shouldRetry(status: "cancelled", hadToolCalls: false, userSpeaking: false)
            case .incomplete: r.shouldRetry(status: "incomplete", hadToolCalls: false, userSpeaking: false)
            case .failedWithToolCalls: r.shouldRetry(status: "failed", hadToolCalls: true, userSpeaking: false)
            case .failedWhileTheUserSpeaks: r.shouldRetry(status: "failed", hadToolCalls: false, userSpeaking: true)
            }
        }
    }

    @Test func aFailedReplyIsRetriedOnceButNotASecondTimeInARow() {
        #expect(retries([.failed, .failed, .failed]) == [true, false, false])
    }

    @Test func aCompletedReplyMakesTheNextFailureRetryableAgain() {
        #expect(retries([.failed, .completed, .failed, .failed]) == [true, false, true, false])
    }

    @Test func aFailedReplyThatCarriedToolCallsIsNotRetriedAndDoesNotUseUpTheRetry() {
        #expect(retries([.failedWithToolCalls, .failed]) == [false, true])
    }

    @Test func noRetryWhileTheUserIsSpeaking() {
        #expect(retries([.failedWhileTheUserSpeaks, .failed]) == [false, true])
    }

    @Test func onlyAFailureIsRetried() {
        #expect(retries([.completed, .cancelled, .incomplete]) == [false, false, false])
    }
}
