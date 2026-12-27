
const { maxOutputTokens } = require('../config/aiLimits');
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const MODEL = process.env.CLOUDFLARE_CHAT_MODEL;
const AI_TIMEOUT_MS = 70_000;

async function chat(messages, { beforeRequest, onUsage } = {}) {
    // Kiểm tra cấu hình trước khi gửi yêu cầu để báo lỗi thiếu .env rõ ràng.
    if (!ACCOUNT_ID || !API_TOKEN || !MODEL) {
        throw new Error('Missing Cloudflare AI configuration');
    }

    const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`;

    // Chỉ ghi thống kê khi đã qua kiểm tra cấu hình và được cấp lượt gọi.
    const reservation = await beforeRequest?.(MODEL);
    const measurement = { model: MODEL, succeeded: false, usage: null, startedAt: reservation?.startedAt ?? Date.now() };
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${API_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                messages,
                max_tokens: maxOutputTokens,
                // Yêu cầu model trả lời trực tiếp, tắt phần suy luận nếu model hỗ trợ.
                chat_template_kwargs: {
                    enable_thinking: false
                }
            }),

            // Hủy yêu cầu sau 70 giây để command không chờ vô hạn.
            signal: AbortSignal.timeout(AI_TIMEOUT_MS)

        });

        if (response.status === 429) throw new Error('CLOUDFLARE_LIMIT');
        const result = await response.json();
        measurement.usage = result.result?.usage ?? null;

        console.log('[Cloudflare] HTTP Status:', response.status);

        // Kiểm tra cả mã HTTP và cờ success vì API có thể báo lỗi trong nội dung JSON.
        if (!response.ok || !result.success) {
            console.error('[Cloudflare] API errors:', result.errors);

            throw new Error(
                `Cloudflare API failed: HTTP ${response.status}`
            );
        }

        const answer = extractAnswer(result);
        measurement.succeeded = true;
        return answer;
    } finally {
        // Lỗi ghi thống kê không được làm mất câu trả lời hoặc che lỗi gốc của API.
        if (onUsage) {
            try {
                await onUsage(measurement, reservation);
            } catch (error) {
                console.error('AI usage tracking failed:', error.name, error.original?.code);
            }
        }
    }
}

function extractAnswer(result) {
    // Lấy câu trả lời đầu tiên theo cấu trúc choices mà model hiện tại trả về.
    const choice = result.result?.choices?.[0];

    if (!choice) {
        throw new Error('Cloudflare returned no choices');
    }

    console.log('[Cloudflare] Finish reason:', choice.finish_reason);
    console.log('[Cloudflare] Usage:', result.result?.usage);

    // Không trả câu trả lời bị cắt giữa chừng do chạm giới hạn token.
    if (choice.finish_reason === 'length') {
        throw new Error(
            'AI response was truncated. Token limit reached.'
        );
    }

    const answer = choice.message?.content;

    if (typeof answer !== 'string' || !answer.trim()) {
        console.error(
            '[Cloudflare] Unexpected message:',
            JSON.stringify(choice.message, null, 2)
        );

        throw new Error('Cloudflare AI returned empty content');
    }

    return answer.trim();
}

module.exports = { chat };
