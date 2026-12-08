package dev.ion.totem

import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
private val main = Handler(Looper.getMainLooper())

fun obj(vararg pairs: Pair<String, Any?>) = JSONObject().apply { pairs.forEach { (k, v) -> put(k, v) } }

class CoreLink(private val base: String, private val token: String, val onMessage: (JSONObject) -> Unit, val onConnected: (Boolean) -> Unit) {
    private var socket: WebSocket? = null
    private var stopped = false
    var connected = false
        private set

    fun connect() {
        if (stopped) return
        val url = base.trimEnd('/').replaceFirst("http", "ws") + "/ear"
        socket = http.newWebSocket(Request.Builder().url(url).header("Authorization", "Bearer $token").build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = main.post { if (socket === webSocket) { connected = true; onConnected(true) } }.let { }
            override fun onMessage(webSocket: WebSocket, text: String) = main.post { if (socket === webSocket) onMessage(JSONObject(text)) }.let { }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = dropped(webSocket)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = dropped(webSocket)
        })
    }

    private fun dropped(webSocket: WebSocket) = main.post {
        if (socket !== webSocket) return@post
        socket = null
        if (connected) { connected = false; onConnected(false) }
        main.postDelayed({ connect() }, 2000)
    }.let { }

    fun send(message: JSONObject) {
        if (connected) socket?.send(message.toString())
    }

    fun event(name: String, data: JSONObject = JSONObject()) = send(obj("type" to "event", "name" to name, "data" to data))

    fun get(path: String, done: (JSONObject?) -> Unit) {
        http.newCall(Request.Builder().url(base.trimEnd('/') + path).header("Authorization", "Bearer $token").build()).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = main.post { done(null) }.let { }
            override fun onResponse(call: Call, response: Response) {
                val body = response.use { if (it.isSuccessful) it.body?.string() else null }
                main.post { done(body?.let { runCatching { JSONObject(it) }.getOrNull() }) }
            }
        })
    }

    fun close() {
        stopped = true
        socket?.close(1000, null)
        socket = null
    }
}

class Realtime(private val on: Listener) {
    interface Listener {
        fun audio(pcm: ByteArray, itemId: String)
        fun speechStarted()
        fun speechStopped()
        fun responseDone(calls: List<JSONObject>, status: String)
        fun transcript(role: String, text: String, status: String)
        fun closed()
        fun busy()
    }

    private var socket: WebSocket? = null
    private val outbox = ArrayList<String>()
    private var open = false
    private val reported = HashSet<String>()
    val closed: Boolean get() = socket == null

    fun connect(url: String, token: String, sessionUpdate: String) {
        if (socket != null) return
        socket = http.newWebSocket(Request.Builder().url(url).header("Authorization", "Bearer $token").build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = main.post {
                if (socket !== webSocket) return@post
                open = true
                webSocket.send(sessionUpdate)
                outbox.forEach { webSocket.send(it) }
                outbox.clear()
            }.let { }
            override fun onMessage(webSocket: WebSocket, text: String) = main.post { if (socket === webSocket) handle(JSONObject(text)) }.let { }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = main.post { if (socket === webSocket) markClosed() }.let { }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = main.post { if (socket === webSocket) markClosed() }.let { }
        })
    }

    fun close() {
        socket?.close(1000, null)
        markClosed()
    }

    fun appendAudio(pcm: ByteArray) = send(obj("type" to "input_audio_buffer.append", "audio" to Base64.encodeToString(pcm, Base64.NO_WRAP)), droppable = true)
    fun clearInput() { if (open) send(obj("type" to "input_audio_buffer.clear")) }
    fun cancel() { if (open) send(obj("type" to "response.cancel")) }
    fun respond() = send(obj("type" to "response.create"))
    fun truncate(itemId: String, ms: Int) = send(obj("type" to "conversation.item.truncate", "item_id" to itemId, "content_index" to 0, "audio_end_ms" to ms))

    fun inject(text: String) {
        val content = JSONArray().put(obj("type" to "input_text", "text" to "[ion-core] $text"))
        send(obj("type" to "conversation.item.create", "item" to obj("type" to "message", "role" to "user", "content" to content)))
        respond()
    }

    fun toolOutputs(outputs: List<Pair<String, String>>) {
        outputs.forEach { (callId, output) -> send(obj("type" to "conversation.item.create", "item" to obj("type" to "function_call_output", "call_id" to callId, "output" to output))) }
        respond()
    }

    private fun send(event: JSONObject, droppable: Boolean = false) {
        val text = event.toString()
        if (open) socket?.send(text) else if (!droppable || outbox.size < 400) outbox.add(text)
    }

    private fun handle(e: JSONObject) {
        when (val type = e.optString("type")) {
            "response.output_audio.delta", "response.audio.delta" -> on.audio(Base64.decode(e.optString("delta"), Base64.DEFAULT), e.optString("item_id"))
            "input_audio_buffer.speech_started" -> on.speechStarted()
            "input_audio_buffer.speech_stopped" -> on.speechStopped()
            "response.output_audio_transcript.done", "response.audio_transcript.done" -> {
                reported.add(e.optString("item_id"))
                on.transcript("assistant", e.optString("transcript"), "completed")
            }
            "conversation.item.input_audio_transcription.completed" -> on.transcript("user", e.optString("transcript"), "completed")
            "response.done" -> {
                val response = e.optJSONObject("response") ?: JSONObject()
                val status = response.optString("status", "completed")
                val output = response.optJSONArray("output") ?: JSONArray()
                val calls = ArrayList<JSONObject>()
                for (i in 0 until output.length()) {
                    val item = output.getJSONObject(i)
                    if (item.optString("type") == "function_call") calls.add(item)
                    if (item.optString("type") == "message" && item.optString("id") !in reported) {
                        val parts = item.optJSONArray("content") ?: JSONArray()
                        val text = (0 until parts.length()).map { parts.getJSONObject(it).let { p -> p.optString("transcript", p.optString("text")) } }.joinToString(" ").trim()
                        if (text.isNotEmpty()) on.transcript("assistant", text, status)
                    }
                }
                on.responseDone(calls, status)
            }
            "error" -> {
                Log.i("ion", "realtime error: $e")
                val error = e.optJSONObject("error")
                if (error?.optString("code") == "conversation_already_has_active_response" || error?.optString("message")?.contains("already has an active response") == true) on.busy()
            }
            else -> if (type.startsWith("session.")) Log.i("ion", "realtime: $type")
        }
    }

    private fun markClosed() {
        if (socket == null) return
        socket = null
        open = false
        outbox.clear()
        reported.clear()
        on.closed()
    }
}
