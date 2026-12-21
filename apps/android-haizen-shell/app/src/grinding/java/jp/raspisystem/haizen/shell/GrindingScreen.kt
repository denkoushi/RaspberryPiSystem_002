package jp.raspisystem.haizen.shell

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.SpannableString
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ScrollView
import android.widget.TextView
import androidx.camera.view.PreviewView
import androidx.core.view.doOnLayout
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter

internal enum class GrindingFeedback(
    val title: String, val label: String, val background: String, val foreground: String, val sound: GrindingSound
) {
    ARRIVED("着", "着", "#1f6f43", "#8fe3a8", GrindingSound.ARRIVAL),
    COMPLETED("完了", "完", "#1d4fd1", "#9db4ff", GrindingSound.COMPLETE),
    UNDONE("取り消しました", "取消済み", "#3a4252", "#c8cfdb", GrindingSound.UNDO),
    QUEUED("送信待ち", "送信待ち", "#7a4a10", "#ffb366", GrindingSound.QUEUED),
    NONE("研削の工程なし", "工程なし", "#8a1c1c", "#ff8a8a", GrindingSound.ERROR),
    INVALID("読み取れません", "読取エラー", "#8a1c1c", "#ff8a8a", GrindingSound.ERROR),
    ERROR("送信エラー", "エラー", "#8a1c1c", "#ff8a8a", GrindingSound.ERROR)
}

internal data class GrindingResult(val entry: GrindingOperation, val feedback: GrindingFeedback) {
    val title: String get() = if (feedback == GrindingFeedback.QUEUED) {
        when (entry.action) {
            GrindingAction.ARRIVAL -> "着(送信待ち)"
            GrindingAction.COMPLETE -> "完了(送信待ち)"
            GrindingAction.UNDO, GrindingAction.UNDO_ARRIVAL -> "取消(送信待ち)"
        }
    } else feedback.title
}

internal class GrindingScreen(context: Context, canOpenPhotos: () -> Boolean, openPhotos: () -> Unit) : LinearLayout(context) {
    val title = text("研削", 16, 700, "#c8cfdb")
    val preview = PreviewView(context).apply {
        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        scaleType = PreviewView.ScaleType.FILL_CENTER
    }
    val update = text("", 18, 700)

    private val frameColor = "#3fbf75"
    private val recordingColor = "#ff5252"
    private val connection = text("", 16, 700)
    private val frame = FrameLayout(context)
    private val frameStroke = View(context)
    private val mic = ImageView(context).apply {
        setImageResource(R.drawable.grinding_mic)
        setPadding(dp(12), dp(12), dp(12), dp(12))
        background = box("#b32632", 30)
        visibility = GONE
    }
    private val results = column()
    private val conversation = column()
    private val chatScroll = scroll(conversation)
    private var replyView: TextView? = null
    private val selection = column()
    private val card = column()
    private val status = text("", 32, 900)
    private val order = text("", 32, 900).apply { letterSpacing = 0.03f }
    private val resource = text("", 18, 700)
    private val history = column()
    private val timeFormat = DateTimeFormatter.ofPattern("HH:mm:ss")
    private var armedId: String? = null
    private val disarm = Runnable { armedId = null; redraw?.invoke() }
    private var redraw: (() -> Unit)? = null

    init {
        orientation = VERTICAL
        setBackgroundColor(color("#0f1115"))
        clipToPadding = false
        setPadding(dp(16), dp(14), dp(16), dp(16))

        val header = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL; isBaselineAligned = false }
        header.addView(title, LayoutParams(0, dp(24), 1f))
        title.gravity = Gravity.CENTER_VERTICAL
        connection.gravity = Gravity.CENTER_VERTICAL
        header.addView(connection, LayoutParams(WRAP_CONTENT, dp(24)))
        header.addView(text("⋮", 22, 700, "#c8cfdb").apply {
            gravity = Gravity.CENTER
            setPadding(0, 0, dp(4), 0)
            contentDescription = "メニュー"
            setOnClickListener { anchor ->
                if (!canOpenPhotos()) return@setOnClickListener
                PopupMenu(context, anchor).apply {
                    menu.add("段取写真")
                    setOnMenuItemClickListener { if (canOpenPhotos()) openPhotos(); true }
                    show()
                }
            }
        }, LayoutParams(dp(48), MATCH_PARENT))
        addView(update, LayoutParams(MATCH_PARENT, dp(48)).apply { bottomMargin = dp(12) })
        // Use the existing space above and below the 24dp band for the menu target.
        addView(header, LayoutParams(MATCH_PARENT, dp(48)).apply {
            topMargin = -dp(12)
            bottomMargin = -dp(12)
            rightMargin = -dp(4)
        })

        frame.background = box("#1b1f27", 20)
        frame.clipToOutline = true
        frame.addView(preview, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        val guide = View(context).apply {
            background = box(Color.TRANSPARENT, 10).apply { setStroke(dp(2), color("#5b6477"), dp(7).toFloat(), dp(4).toFloat()) }
        }
        frame.addView(guide, FrameLayout.LayoutParams(dp(280), dp(96), Gravity.CENTER))
        frame.addView(View(context).apply { setBackgroundColor(color("#ccff5a5a")) },
            FrameLayout.LayoutParams(MATCH_PARENT, dp(2), Gravity.CENTER).apply {
                leftMargin = dp(60)
                rightMargin = dp(60)
            }
        )
        frame.addView(frameStroke, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        frame.addView(mic, FrameLayout.LayoutParams(dp(58), dp(58), Gravity.CENTER))

        card.minimumHeight = dp(128)
        card.setPadding(dp(18), dp(14), dp(18), dp(14))
        card.addView(status)
        card.addView(order, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(4) })
        card.addView(resource, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(4) })
        results.addView(card)
        val historyScroll = scroll(history)
        results.addView(historyScroll, LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(12) })
        addView(results, LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(12) })
        addView(selection, LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(12) })
        selection.visibility = GONE
        chatScroll.visibility = GONE
        addView(chatScroll, LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(12) })
        addView(frame, LayoutParams(MATCH_PARENT, dp(230)).apply { topMargin = dp(12) })
        showMicrophone(false)
        showResults(null, emptyList(), emptySet()) {}
    }

    fun showConnection(online: Boolean, pending: Int) {
        val waiting = !online || pending > 0
        connection.text = if (waiting) "送信待ち ${pending}件" else "接続中"
        connection.setTextColor(color(if (waiting) "#ffb366" else "#8fe3a8"))
    }

    fun showVoice(messages: List<Pair<Boolean, String>>, state: String, recording: Boolean) {
        results.visibility = GONE
        chatScroll.visibility = VISIBLE
        showMicrophone(recording)
        conversation.removeAllViews()
        replyView = null
        for ((isQuestion, message) in messages) {
            val bubble = text(message, 20, 400).apply {
                background = box(if (isQuestion) "#1a2a55" else "#232833", 14)
                setPadding(dp(14), dp(10), dp(14), dp(10))
            }
            conversation.addView(bubble, LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = if (isQuestion) Gravity.END else Gravity.START
                if (isQuestion) marginStart = dp(40) else marginEnd = dp(40)
                bottomMargin = dp(8)
            })
            replyView = bubble.takeUnless { isQuestion }
        }
        if (state.isNotEmpty()) {
            conversation.addView(text(state, 20, 700, "#c8cfdb").apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(8), 0, dp(8))
            }, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        val latest = conversation.getChildAt(conversation.childCount - 1) ?: return
        chatScroll.doOnLayout { if (latest.parent === conversation) chatScroll.scrollTo(0, latest.top) }
    }

    fun highlightVoice(sentence: String) {
        val view = replyView ?: return
        val wholeReply = view.text.toString()
        val start = wholeReply.indexOf(sentence)
        view.text = if (sentence.isEmpty() || start < 0) wholeReply else SpannableString(wholeReply).apply {
            val end = start + sentence.length
            setSpan(StyleSpan(Typeface.BOLD), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(BackgroundColorSpan(color("#354c82")), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    fun hideVoice() {
        if (chatScroll.visibility != VISIBLE) return
        replyView = null
        conversation.removeAllViews()
        chatScroll.visibility = GONE
        results.visibility = if (selection.visibility == VISIBLE) GONE else VISIBLE
        showMicrophone(false)
    }

    fun showMicrophone(recording: Boolean) {
        mic.visibility = if (recording) VISIBLE else GONE
        frameStroke.background = box(Color.TRANSPARENT, 20, if (recording) recordingColor else frameColor, 4)
    }

    /** Fills the results area with one big card (countdown), or shows a plain notice above the history. */
    fun showNotice(title: String, orderNumber: String, background: String, fill: Boolean = false, size: Int = 32) {
        card.background = box(background, 20)
        card.layoutParams = LayoutParams(MATCH_PARENT, if (fill) MATCH_PARENT else WRAP_CONTENT)
        card.gravity = if (fill) Gravity.CENTER else Gravity.START
        status.textSize = size.toFloat()
        status.text = title
        order.text = orderNumber
        resource.text = ""
        history.parent.let { (it as View).visibility = if (fill) GONE else VISIBLE }
    }

    fun showResults(last: GrindingResult?, recent: List<GrindingResult>, pendingUndos: Set<String>, undo: (GrindingOperation) -> Unit) {
        card.background = box(last?.feedback?.background ?: "#181c23", 20)
        card.layoutParams = LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        card.gravity = Gravity.START
        status.textSize = 32f
        (history.parent as View).visibility = VISIBLE
        status.text = last?.title.orEmpty()
        order.text = last?.entry?.orderNumber.orEmpty()
        resource.text = last?.entry?.resourceCd.orEmpty().let { if (it.isEmpty()) "" else "資源CD $it" }
        showHistory(recent, pendingUndos, undo)
    }

    /** Redraws only the rows, so a cancel prompt that runs out never covers a notice or countdown in the card. */
    private fun showHistory(recent: List<GrindingResult>, pendingUndos: Set<String>, undo: (GrindingOperation) -> Unit) {
        history.removeAllViews()
        redraw = { showHistory(recent, pendingUndos, undo) }
        fun canUndo(result: GrindingResult) =
            (result.feedback == GrindingFeedback.ARRIVED || result.feedback == GrindingFeedback.COMPLETED) &&
                result.entry.historyId !in pendingUndos
        if (armedId != null && recent.none { it.entry.historyId == armedId && canUndo(it) }) {
            removeCallbacks(disarm)
            armedId = null
        }
        for ((index, result) in recent.withIndex()) {
            val entry = result.entry
            val armed = entry.historyId == armedId
            val row = LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                background = if (armed) box(color("#2a1a1d"), 12, "#ff8a8a", 2) else box("#181c23", 12)
                setPadding(dp(12), 0, dp(6), 0)
            }
            row.addView(text(OffsetDateTime.parse(entry.scannedAt).format(timeFormat), 16, 400, "#c8cfdb"))
            row.addView(text(entry.orderNumber, 18, 800), LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { leftMargin = dp(8) })
            val label = text(result.feedback.label, 18, 800, result.feedback.foreground).apply {
                gravity = Gravity.CENTER_VERTICAL
                maxLines = 2
                setAutoSizeTextTypeUniformWithConfiguration(11, 18, 1, TypedValue.COMPLEX_UNIT_SP)
                if (result.feedback == GrindingFeedback.COMPLETED && entry.resourceCd.isNotEmpty()) append(" ${entry.resourceCd}")
            }
            row.addView(label, LayoutParams(0, MATCH_PARENT, 1f).apply { leftMargin = dp(8) })
            if (armed) {
                val undoButton = button("取消", 16)
                styleButton(undoButton, 10, "#8a1c1c", "#ff8a8a", 2)
                undoButton.setOnClickListener { undo(entry) }
                row.addView(undoButton, LayoutParams(dp(64), dp(40)))
            } else if (canUndo(result)) {
                row.setOnClickListener {
                    armedId = entry.historyId
                    removeCallbacks(disarm)
                    postDelayed(disarm, 3_000)
                    showHistory(recent, pendingUndos, undo)
                }
            }
            history.addView(row, LayoutParams(MATCH_PARENT, dp(48)).apply { if (index > 0) topMargin = dp(6) })
        }
    }

    fun showCandidates(
        productNo: String,
        candidates: List<GrindingCandidate>,
        pick: (GrindingCandidate) -> Unit,
        cancel: () -> Unit
    ) {
        results.visibility = GONE
        selection.visibility = VISIBLE
        selection.removeAllViews()
        val header = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        header.addView(text(productNo, 30, 900), LayoutParams(0, WRAP_CONTENT, 1f))
        header.addView(text("資源CD", 18, 700, "#9db4ff"))
        selection.addView(header)
        val grid = column()
        val labels = grindingButtonLabels(candidates)
        for ((rowIndex, values) in candidates.chunked(2).withIndex()) {
            val row = LinearLayout(context)
            for ((col, candidate) in values.withIndex()) {
                val label = labels[rowIndex * 2 + col]
                val choice = button(label, if ('\n' in label) 24 else 32)
                styleButton(choice, 16, "#1a2a55", "#4f7cff", 3)
                choice.setOnClickListener { pick(candidate) }
                row.addView(choice, LayoutParams(0, dp(88), 1f).apply { if (col == 0) rightMargin = dp(10) })
            }
            if (values.size == 1) row.addView(View(context), LayoutParams(0, dp(88), 1f))
            grid.addView(row, LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { if (rowIndex > 0) topMargin = dp(10) })
        }
        selection.addView(scroll(grid), LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(10) })
        val back = button("やめる", 20)
        styleButton(back, 14, "#1b1f27", "#3a4252", 2)
        back.setOnClickListener { cancel() }
        selection.addView(back, LayoutParams(MATCH_PARENT, dp(56)).apply { topMargin = dp(10) })
    }

    fun hideCandidates() {
        selection.visibility = GONE
        results.visibility = VISIBLE
    }

    private fun color(value: String) = Color.parseColor(value)
    private fun dp(value: Int) = (resources.displayMetrics.density * value + 0.5f).toInt()
    private fun column() = LinearLayout(context).apply { orientation = VERTICAL }
    private fun scroll(content: View) = ScrollView(context).apply {
        addView(content, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private fun applyText(view: TextView, value: String, size: Int, weight: Int, foreground: String) {
        view.text = value
        view.setTextColor(color(foreground))
        view.textSize = size.toFloat()
        view.includeFontPadding = false
        view.typeface = if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, weight, false)
            else if (weight >= 700) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    }

    private fun text(value: String, size: Int, weight: Int, foreground: String = "#f2f4f8") =
        TextView(context).also { applyText(it, value, size, weight, foreground) }

    private fun button(value: String, size: Int) = Button(context).apply {
        applyText(this, value, size, 900, "#ffffff")
        isAllCaps = false
        stateListAnimator = null
        minHeight = 0
        minWidth = 0
        setPadding(0, 0, 0, 0)
    }

    private fun box(fill: String, radius: Int) = box(color(fill), radius)

    private fun box(fill: Int, radius: Int, stroke: String? = null, width: Int = 0) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(width), color(stroke))
    }

    private fun styleButton(button: Button, radius: Int, fill: String, stroke: String, width: Int) {
        button.background = RippleDrawable(
            ColorStateList.valueOf(color("#38ffffff")), box(color(fill), radius, stroke, width), null
        )
    }
}
