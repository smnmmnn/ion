import Foundation

nonisolated struct FailedReplyRetry {
    private var retried = false

    mutating func shouldRetry(status: String, hadToolCalls: Bool, userSpeaking: Bool) -> Bool {
        if status == "failed" && !hadToolCalls && !retried && !userSpeaking {
            retried = true
            return true
        }
        if status != "failed" { retried = false }
        return false
    }
}
