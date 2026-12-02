// Writes the engine's own verdicts (yue2.cpp src/score-check.h) on the shared score cases as JSON lines:
// the studio's Rust test (score/check.rs engine_fixture_verdicts) reads them and must answer the same.
//
// Regenerate after the engine's score-check.h changes (MSVC, VSLANG=1033):
//   cl /nologo /EHsc /std:c++17 /I <yue2.cpp>\src score-check-engine-verdicts.cpp
//   score-check-engine-verdicts.exe crates\music-server\tests\fixtures\score-check\cases.txt > crates\music-server\tests\fixtures\score-check\engine-verdicts.jsonl
#include "score-check.h"

#include <cstdio>
#include <fstream>
#include <string>
#include <string_view>
#include <vector>

static std::string json(const std::string & s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"') {
            out += "\\\"";
        } else if (c == '\\') {
            out += "\\\\";
        } else if (c == '\n') {
            out += "\\n";
        } else if (c == '\r') {
            out += "\\r";
        } else if (c == '\t') {
            out += "\\t";
        } else if (c < 0x20) {
            char buf[8];
            snprintf(buf, sizeof buf, "\\u%04x", c);
            out += buf;
        } else {
            out += (char) c;
        }
    }
    return out + "\"";
}

static constexpr std::string_view next_fixture(std::string_view & remaining) {
    constexpr std::string_view separator = "@@@@\n";
    const size_t end = remaining.find(separator);
    const auto fixture = remaining.substr(0, end);
    remaining.remove_prefix(end == std::string_view::npos ? remaining.size() : end + separator.size());
    return fixture;
}

static_assert([] {
    std::string_view remaining = "X:1\n@@@@\nX:2";
    return next_fixture(remaining) == "X:1\n" && next_fixture(remaining) == "X:2" && remaining.empty();
}(), "the final score must be read without a closing delimiter or newline");

static bool emit(std::string_view block) {
    std::string abc(block);
    for (auto [token, text] : { std::pair<const char *, const char *>{ "<CR>", "\r" }, { "<SP>", " " }, { "<TAB>", "\t" } }) {
        for (size_t at; (at = abc.find(token)) != std::string::npos;) {
            abc.replace(at, std::string(token).size(), text);
        }
    }
    std::string filled = yue2_score_fill_header(abc);
    return printf("{\"problem\":%s,\"filled\":%s,\"filled_problem\":%s}\n", json(yue2_score_problem(abc)).c_str(),
                  json(filled).c_str(), json(yue2_score_problem(filled)).c_str()) >= 0;
}

int main(int argc, char ** argv) {
    if (argc != 2) {
        fprintf(stderr, "usage: score-check-engine-verdicts cases.txt\n");
        return 1;
    }
    std::ifstream in(argv[1], std::ios::binary);
    if (!in) {
        fprintf(stderr, "[ERROR] cannot read %s\n", argv[1]);
        return 1;
    }
    std::string contents, line;
    while (std::getline(in, line)) {
        contents += line;
        if (!in.eof()) {
            contents += '\n';
        }
    }
    if (in.bad() || !in.eof()) {
        fprintf(stderr, "[ERROR] failed while reading %s\n", argv[1]);
        return 1;
    }

    std::vector<std::string_view> fixtures;
    for (std::string_view remaining = contents; !remaining.empty();) {
        const auto fixture = next_fixture(remaining);
        if (!fixture.empty()) {
            fixtures.push_back(fixture);
        }
    }

    size_t verdict_count = 0;
    for (const auto fixture : fixtures) {
        if (!emit(fixture)) {
            break;
        }
        ++verdict_count;
    }
    if (verdict_count != fixtures.size()) {
        fprintf(stderr, "[ERROR] wrote %zu verdicts for %zu fixtures\n", verdict_count, fixtures.size());
        return 1;
    }
    if (fflush(stdout) != 0) {
        fprintf(stderr, "[ERROR] failed to flush verdicts\n");
        return 1;
    }
    return 0;
}
