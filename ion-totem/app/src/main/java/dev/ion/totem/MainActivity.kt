package dev.ion.totem

import android.Manifest
import android.animation.ValueAnimator
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.LinearLayout

enum class Light(val color: Int, val motion: String) {
    Away(Color.rgb(60, 60, 60), "steady"),
    Off(Color.BLACK, "steady"),
    Listening(Color.rgb(255, 170, 90), "breathe"),
    Working(Color.rgb(120, 160, 255), "circle"),
    News(Color.rgb(140, 230, 170), "sweep"),
    NeedsYou(Color.rgb(255, 90, 140), "steady"),
}

class Ring(context: Context) : View(context) {
    var light = Light.Away
        set(value) { field = value; invalidate() }
    private var phase = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
    private val clock = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 3000
        repeatCount = ValueAnimator.INFINITE
        addUpdateListener { phase = it.animatedValue as Float; invalidate() }
        start()
    }

    override fun onDraw(canvas: Canvas) {
        val size = minOf(width, height) * 0.7f
        paint.strokeWidth = size / 12
        paint.color = light.color
        val left = (width - size) / 2
        val top = (height - size) / 2
        val wave = (kotlin.math.sin(phase * 2 * Math.PI) * 0.5 + 0.5).toFloat()
        when (light.motion) {
            "breathe" -> { paint.alpha = (110 + 145 * wave).toInt(); canvas.drawArc(left, top, left + size, top + size, 0f, 360f, false, paint) }
            "circle" -> canvas.drawArc(left, top, left + size, top + size, phase * 360f, 70f, false, paint)
            "sweep" -> canvas.drawArc(left, top, left + size, top + size, -90f, 360f * phase, false, paint)
            else -> canvas.drawArc(left, top, left + size, top + size, 0f, 360f, false, paint)
        }
    }

    override fun onDetachedFromWindow() {
        clock.cancel()
        super.onDetachedFromWindow()
    }
}

class MainActivity : Activity() {
    private lateinit var ring: Ring

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        ring = Ring(this).apply { setBackgroundColor(Color.BLACK) }
        ring.setOnClickListener { EarService.current?.press() }
        ring.setOnLongClickListener { settings(); true }
        setContentView(ring)
        EarService.onLight = { runOnUiThread { ring.light = it } }
        val missing = listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS).filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1) else start()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) = start()

    private fun start() {
        val prefs = getSharedPreferences("ion", MODE_PRIVATE)
        if (prefs.getString("core", "").isNullOrEmpty()) return settings()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) startForegroundService(Intent(this, EarService::class.java))
    }

    private fun settings() {
        val prefs = getSharedPreferences("ion", MODE_PRIVATE)
        val core = EditText(this).apply { hint = "https://your-mac.tailnet.ts.net:7811"; setText(prefs.getString("core", "")) }
        val token = EditText(this).apply { hint = "token from ~/.ion/token"; setText(prefs.getString("token", "")) }
        val form = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 24, 48, 0); addView(core); addView(token) }
        AlertDialog.Builder(this).setTitle("Ion core").setView(form).setPositiveButton("Save") { _, _ ->
            prefs.edit().putString("core", core.text.toString().trim()).putString("token", token.text.toString().trim()).apply()
            stopService(Intent(this, EarService::class.java))
            start()
        }.show()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) return super.onKeyDown(keyCode, event)
        if (event?.repeatCount == 0) EarService.current?.press()
        return true
    }
}
