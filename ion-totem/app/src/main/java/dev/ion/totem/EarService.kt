package dev.ion.totem

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONObject

class EarService : Service(), Realtime.Listener {
    companion object {
        var current: EarService? = null
        var onLight: (Light) -> Unit = {}
        const val WINDOW_MS = 10_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var core: CoreLink
    private val realtime = Realtime(this)
    private val player = Player()
    private val mic = Mic { pcm -> main.post { micAudio(pcm) } }

    private var gateOpen = false
    private var userSpeaking = false
    private var awaitingReply = false
    private var wasPlaying = false
    private var fetching = false
    private var endRequested = false
    private var currentItem = ""
    private var lastState = ""
    private var lastAnnounce: Pair<String, Long>? = null
    private val pendingCalls = HashSet<String>()
    private val finishedCalls = ArrayList<Pair<String, String>>()
    private var status = JSONObject()
    private val closeLater = Runnable { if (userSpeaking || player.isPlaying || pendingCalls.isNotEmpty()) scheduleClose() else closeGate("quiet") }
    private val tick = object : Runnable {
        override fun run() {
            val playing = player.isPlaying
            if (wasPlaying && !playing) {
                report()
                scheduleClose()
            }
            wasPlaying = playing
            if (endRequested && !playing && pendingCalls.isEmpty() && !awaitingReply) {
                endRequested = false
                closeGate("end_conversation")
            }
            main.postDelayed(this, 150)
        }
    }
    private val poll = object : Runnable {
        override fun run() {
            core.get("/status") { s -> if (s != null) status = s; light() }
            main.postDelayed(this, 3000)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        current = this
        val channel = NotificationChannel("ion", "Ion", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val note = Notification.Builder(this, "ion").setContentTitle("Ion").setContentText("Ready").setSmallIcon(android.R.drawable.ic_btn_speak_now).build()
        startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        val prefs = getSharedPreferences("ion", MODE_PRIVATE)
        core = CoreLink(prefs.getString("core", "") ?: "", prefs.getString("token", "") ?: "", ::coreMessage) { connected ->
            if (connected) {
                core.send(obj("type" to "hello", "version" to "0.1", "kind" to "totem"))
                core.send(obj("type" to "headset", "connected" to true, "name" to "speaker"))
                lastState = ""
                report()
            }
            light()
        }
        core.connect()
        main.post(tick)
        main.post(poll)
    }

    override fun onDestroy() {
        current = null
        main.removeCallbacksAndMessages(null)
        mic.stop()
        realtime.close()
        core.close()
        player.release()
        super.onDestroy()
    }

    fun press() {
        when {
            player.isPlaying -> {
                realtime.cancel()
                player.flush()
                core.event("stopped_by_press")
                report()
                scheduleClose()
            }
            gateOpen -> closeGate("press")
            else -> openGate("press")
        }
    }

    private fun openGate(reason: String) {
        if (!gateOpen) {
            gateOpen = true
            mic.start()
            ensureRealtime()
            core.event("window_opened", obj("reason" to reason))
        }
        scheduleClose()
        report()
    }

    private fun closeGate(reason: String) {
        main.removeCallbacks(closeLater)
        if (!gateOpen) return
        gateOpen = false
        userSpeaking = false
        awaitingReply = false
        endRequested = false
        mic.stop()
        realtime.clearInput()
        core.event("window_closed", obj("reason" to reason))
        report()
    }

    private fun scheduleClose() {
        main.removeCallbacks(closeLater)
        if (gateOpen) main.postDelayed(closeLater, WINDOW_MS)
    }

    private fun micAudio(pcm: ByteArray) {
        if (gateOpen && !player.isPlaying) realtime.appendAudio(pcm)
    }

    private fun ensureRealtime() {
        if (!realtime.closed || fetching) return
        fetching = true
        core.get("/realtime/session") { s ->
            fetching = false
            if (s == null) return@get closeGate("session_error")
            realtime.connect(s.getString("url"), s.getString("token"), s.get("sessionUpdate").toString())
        }
    }

    private fun coreMessage(msg: JSONObject) {
        when (msg.optString("type")) {
            "tool_result" -> {
                val callId = msg.optString("callId")
                if (!pendingCalls.remove(callId)) return
                finishedCalls.add(callId to msg.optString("output", "{}"))
                if (pendingCalls.isEmpty()) {
                    realtime.toolOutputs(finishedCalls.toList())
                    finishedCalls.clear()
                }
            }
            "announce" -> {
                openGate("announce")
                lastAnnounce = msg.optString("id") to System.currentTimeMillis()
                awaitingReply = true
                report()
                realtime.inject(msg.optString("text"))
            }
            "end_conversation" -> endRequested = true
        }
    }

    override fun audio(pcm: ByteArray, itemId: String) {
        if (itemId != currentItem) {
            currentItem = itemId
            player.beginItem()
        }
        awaitingReply = false
        player.enqueue(pcm)
        main.removeCallbacks(closeLater)
        report()
    }

    override fun speechStarted() {
        userSpeaking = true
        awaitingReply = false
        if (player.isPlaying) {
            val played = player.playedMsOfItem()
            if (currentItem.isNotEmpty()) realtime.truncate(currentItem, played)
            player.flush()
            core.event("interrupted", obj("playedMs" to played))
        }
        main.removeCallbacks(closeLater)
        report()
    }

    override fun speechStopped() {
        userSpeaking = false
        awaitingReply = true
        report()
    }

    override fun responseDone(calls: List<JSONObject>, status: String) {
        if (status != "completed") core.event("response_status", obj("status" to status))
        for (call in calls) {
            pendingCalls.add(call.optString("call_id"))
            core.send(obj("type" to "tool_call", "callId" to call.optString("call_id"), "name" to call.optString("name"), "arguments" to call.optString("arguments", "{}")))
        }
        if (calls.isEmpty()) {
            awaitingReply = false
            scheduleClose()
        }
        report()
    }

    override fun transcript(role: String, text: String, status: String) {
        core.send(obj("type" to "transcript", "role" to role, "text" to text, "status" to status))
    }

    override fun busy() {
        val (id, at) = lastAnnounce ?: return
        if (System.currentTimeMillis() - at > 10_000) return
        lastAnnounce = null
        core.event("announce_failed", obj("id" to id))
    }

    override fun closed() {
        pendingCalls.clear()
        finishedCalls.clear()
        awaitingReply = false
        report()
        core.event("realtime_closed")
    }

    private fun report() {
        val state = when {
            userSpeaking -> "user_speaking"
            player.isPlaying || pendingCalls.isNotEmpty() || awaitingReply -> "agent_speaking"
            gateOpen -> "listening"
            else -> "idle"
        }
        light()
        if (state == lastState) return
        lastState = state
        core.send(obj("type" to "voice_state", "state" to state))
    }

    private fun light() = onLight(
        when {
            !core.connected -> Light.Away
            gateOpen -> Light.Listening
            status.optInt("pendingDecisions") > 0 -> Light.NeedsYou
            status.optInt("unheard") > 0 -> Light.News
            status.optInt("runningTasks") > 0 -> Light.Working
            else -> Light.Off
        },
    )
}
