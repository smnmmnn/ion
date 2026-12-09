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

nonisolated struct AfterReply {
    enum Action: Sendable { case endConversation, resetSession }

    private var pending: Action?
    private var armed = false

    mutating func requested(_ action: Action) {
        pending = action
        armed = false
    }

    mutating func replyFinished() {
        if pending != nil { armed = true }
    }

    mutating func clear() {
        pending = nil
        armed = false
    }

    mutating func due(playing: Bool, callsPending: Bool) -> Action? {
        guard let action = pending, armed, !playing, !callsPending else { return nil }
        clear()
        return action
    }

    mutating func refreshNowAfterCoreRestart(playing: Bool, callsPending: Bool, userSpeaking: Bool) -> Bool {
        if !playing && !callsPending && !userSpeaking { return true }
        pending = .resetSession
        armed = true
        return false
    }
}

nonisolated enum HintEcho {
    static let markers = ["their voice assistant", "words they use:"]

    static func matches(_ transcript: String) -> Bool {
        let text = transcript.lowercased()
        return markers.contains { text.contains($0) }
    }
}
