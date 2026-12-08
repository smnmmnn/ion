import Foundation
import Testing
@testable import IonEar

@Suite struct RealtimeClientTests {
    struct Transcript: Equatable {
        let role: String
        let text: String
        let status: String
    }

    private func json(_ object: [String: Any]) -> String {
        let data = try! JSONSerialization.data(withJSONObject: object)
        return String(data: data, encoding: .utf8)!
    }

    @Test func cancelledAudioTranscriptCarriesCancelledStatusInsteadOfCompleted() {
        let client = RealtimeClient()
        var transcripts: [Transcript] = []
        var statuses: [String] = []
        client.onTranscript = { transcripts.append(Transcript(role: $0, text: $1, status: $2)) }
        client.onResponseDone = { _, status, _ in statuses.append(status) }

        client.handle(json([
            "type": "response.output_audio_transcript.done",
            "item_id": "item_1",
            "transcript": "Hey, just wanted to",
        ]))
        #expect(transcripts.isEmpty)

        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "cancelled",
                "output": [[
                    "id": "item_1",
                    "type": "message",
                    "status": "incomplete",
                    "content": [["type": "output_audio", "transcript": "Hey, just wanted to"]],
                ]],
            ],
        ]))

        #expect(transcripts == [Transcript(role: "assistant", text: "Hey, just wanted to", status: "cancelled")])
        #expect(statuses == ["cancelled"])
    }

    @Test func cancelledResponseWithEmptyOutputFallsBackToBufferedAudioTranscript() {
        let client = RealtimeClient()
        var transcripts: [Transcript] = []
        client.onTranscript = { transcripts.append(Transcript(role: $0, text: $1, status: $2)) }

        client.handle(json([
            "type": "response.output_audio_transcript.done",
            "item_id": "item_2",
            "transcript": "Cut off mid sentence",
        ]))
        client.handle(json([
            "type": "response.done",
            "response": ["status": "cancelled", "output": []],
        ]))

        #expect(transcripts == [Transcript(role: "assistant", text: "Cut off mid sentence", status: "cancelled")])
    }

    @Test func incompleteResponseAndIncompleteItemAreNotReportedAsCompleted() {
        let client = RealtimeClient()
        var transcripts: [Transcript] = []
        client.onTranscript = { transcripts.append(Transcript(role: $0, text: $1, status: $2)) }

        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "incomplete",
                "output": [[
                    "id": "item_3",
                    "type": "message",
                    "status": "incomplete",
                    "content": [["type": "output_audio", "transcript": "Partial reply"]],
                ]],
            ],
        ]))
        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "completed",
                "output": [[
                    "id": "item_4",
                    "type": "message",
                    "status": "incomplete",
                    "content": [["type": "output_audio", "transcript": "Truncated item"]],
                ]],
            ],
        ]))

        #expect(transcripts == [
            Transcript(role: "assistant", text: "Partial reply", status: "incomplete"),
            Transcript(role: "assistant", text: "Truncated item", status: "incomplete"),
        ])
    }

    @Test func completedAudioTranscriptIsReportedOnceWithCompletedStatus() {
        let client = RealtimeClient()
        var order: [String] = []
        var transcripts: [Transcript] = []
        client.onTranscript = { role, text, status in
            order.append("transcript")
            transcripts.append(Transcript(role: role, text: text, status: status))
        }
        client.onResponseDone = { _, _, _ in order.append("response_done") }

        client.handle(json([
            "type": "response.output_audio_transcript.done",
            "item_id": "item_5",
            "transcript": "All done.",
        ]))
        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "completed",
                "output": [[
                    "id": "item_5",
                    "type": "message",
                    "status": "completed",
                    "content": [["type": "output_audio", "transcript": "All done."]],
                ]],
            ],
        ]))

        #expect(transcripts == [Transcript(role: "assistant", text: "All done.", status: "completed")])
        #expect(order == ["transcript", "response_done"])
    }

    @Test func responseDoneFallsBackToBufferedTranscriptWhenContentLacksTranscript() {
        let client = RealtimeClient()
        var transcripts: [Transcript] = []
        client.onTranscript = { transcripts.append(Transcript(role: $0, text: $1, status: $2)) }

        client.handle(json([
            "type": "response.output_audio_transcript.done",
            "item_id": "item_6",
            "transcript": "From audio event.",
        ]))
        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "completed",
                "output": [[
                    "id": "item_6",
                    "type": "message",
                    "status": "completed",
                    "content": [["type": "output_audio"]],
                ]],
            ],
        ]))

        #expect(transcripts == [Transcript(role: "assistant", text: "From audio event.", status: "completed")])
    }

    @Test func emptyAudioTranscriptIsIgnoredAndBuffersDoNotLeakAcrossResponses() {
        let client = RealtimeClient()
        var transcripts: [Transcript] = []
        client.onTranscript = { transcripts.append(Transcript(role: $0, text: $1, status: $2)) }

        client.handle(json([
            "type": "response.output_audio_transcript.done",
            "item_id": "item_7",
            "transcript": "",
        ]))
        client.handle(json([
            "type": "response.done",
            "response": ["status": "cancelled", "output": []],
        ]))
        client.handle(json([
            "type": "response.done",
            "response": [
                "status": "completed",
                "output": [[
                    "id": "item_8",
                    "type": "message",
                    "status": "completed",
                    "content": [["type": "output_audio", "transcript": "Next turn."]],
                ]],
            ],
        ]))

        #expect(transcripts == [Transcript(role: "assistant", text: "Next turn.", status: "completed")])
    }
}
