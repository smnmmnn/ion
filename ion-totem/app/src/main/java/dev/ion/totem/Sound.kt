package dev.ion.totem

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import java.util.concurrent.LinkedBlockingQueue

const val RATE = 24_000

class Mic(private val onPcm: (ByteArray) -> Unit) {
    private var record: AudioRecord? = null
    private var thread: Thread? = null
    @Volatile private var running = false

    @SuppressLint("MissingPermission")
    fun start() {
        if (running) return
        val size = maxOf(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), RATE / 5 * 2)
        val rec = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
        record = rec
        running = true
        rec.startRecording()
        thread = Thread {
            val chunk = ByteArray(RATE / 10 * 2)
            while (running) {
                val n = rec.read(chunk, 0, chunk.size)
                if (n > 0) onPcm(chunk.copyOf(n))
            }
        }.also { it.start() }
    }

    fun stop() {
        running = false
        thread?.join(500)
        thread = null
        record?.run { stop(); release() }
        record = null
    }
}

class Player {
    private val track = AudioTrack.Builder()
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setBufferSizeInBytes(RATE * 2)
        .setTransferMode(AudioTrack.MODE_STREAM)
        .build()
    private val queue = LinkedBlockingQueue<Pair<Int, ByteArray>>()
    private val lock = Any()
    @Volatile private var generation = 0
    private var written = 0L
    private var itemStart = 0L
    private var base = 0L

    init {
        track.play()
        Thread {
            while (true) {
                val (gen, pcm) = try { queue.take() } catch (e: InterruptedException) { return@Thread }
                var offset = 0
                while (offset < pcm.size && gen == generation) {
                    val n = synchronized(lock) { if (gen == generation) track.write(pcm, offset, pcm.size - offset, AudioTrack.WRITE_NON_BLOCKING) else 0 }
                    if (n < 0) break
                    offset += n
                    if (offset < pcm.size) Thread.sleep(10)
                }
            }
        }.apply { isDaemon = true; start() }
    }

    private fun played(): Long = base + (track.playbackHeadPosition.toLong() and 0xffffffffL)

    val isPlaying: Boolean get() = synchronized(lock) { played() < written }

    fun beginItem() = synchronized(lock) {
        itemStart = maxOf(written, played())
    }

    fun enqueue(pcm: ByteArray) = synchronized(lock) {
        if (written < played()) written = played()
        written += pcm.size / 2
        queue.put(generation to pcm)
    }

    fun playedMsOfItem(): Int = synchronized(lock) { maxOf(0L, (played() - itemStart) * 1000 / RATE).toInt() }

    fun flush() = synchronized(lock) {
        generation++
        queue.clear()
        track.pause()
        track.flush()
        track.play()
        base = written - (track.playbackHeadPosition.toLong() and 0xffffffffL)
        written = played()
        itemStart = written
    }

    fun release() = track.release()
}
