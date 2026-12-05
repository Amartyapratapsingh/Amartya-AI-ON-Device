// Build against the sherpa-onnx C API with scripts/build-wake.ps1.
#include "sherpa-onnx/c-api/c-api.h"
// MSVC's floating-point marker for a CRT-free DLL.
extern "C" { int _fltused = 0; }

extern "C" __declspec(dllexport) const SherpaOnnxKeywordSpotter* OpenNames() {
    static SherpaOnnxKeywordSpotterConfig config;
    config.feat_config = {16000, 80};
    config.model_config.transducer = {"encoder.onnx", "decoder.onnx", "joiner.onnx"};
    config.model_config.tokens = "tokens.txt";
    config.model_config.num_threads = 1;
    config.model_config.provider = "cpu";
    config.keywords_file = "names.txt";
    config.keywords_threshold = 0.25f;
    config.keywords_score = 1;
    config.num_trailing_blanks = 4;
    config.max_active_paths = 24;
    return SherpaOnnxCreateKeywordSpotter(&config);
}

extern "C" __declspec(dllexport) int MatchName(const SherpaOnnxKeywordSpotter* model,
        const float* samples, int count, int rate) {
    if (!model || !samples || rate <= 0 || count <= 0) return 0;
    auto stream = SherpaOnnxCreateKeywordStream(model);
    if (!stream) return 0;
    SherpaOnnxOnlineStreamAcceptWaveform(stream, rate, samples, count);
    SherpaOnnxOnlineStreamInputFinished(stream);
    int tail = 0;
    bool found = false;
    while (!found && SherpaOnnxIsKeywordStreamReady(model, stream)) {
        SherpaOnnxDecodeKeywordStream(model, stream);
        auto result = SherpaOnnxGetKeywordResult(model, stream);
        if (result && result->keyword && result->keyword[0] && result->count > 0) {
            // The segment ends with 250 ms of quiet and 500 ms of encoder padding.
            // A name in the middle of a longer sentence is not a call to the app.
            float speechEnd = static_cast<float>(count) / rate - 0.75f;
            float lastPhone = result->start_time + result->timestamps[result->count - 1];
            const char* key = result->keyword;
            float firstPhone = result->start_time + result->timestamps[0];
            bool startsWithHey = key[0]=='H' && key[1]=='E' && key[2]=='Y' && key[3]=='_';
            bool endsWithName = lastPhone >= speechEnd - 0.38f;
            found = key[0] != '_' && (endsWithName || (startsWithHey && firstPhone < 0.65f));
            if (found) tail = static_cast<int>(lastPhone * rate) + 1;
            if (!found) SherpaOnnxResetKeywordStream(model, stream);
        }
        if (result) SherpaOnnxDestroyKeywordResult(result);
    }
    SherpaOnnxDestroyOnlineStream(stream);
    return tail;
}
