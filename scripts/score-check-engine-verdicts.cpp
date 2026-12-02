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

static void emit(const std::string & block) {
    std::string abc = block;
    for (auto [token, text] : { std::pair<const char *, const char *>{ "<CR>", "\r" }, { "<SP>", " " }, { "<TAB>", "\t" } }) {
        for (size_t at; (at = abc.find(token)) != std::string::npos;) {
            abc.replace(at, std::string(token).size(), text);
        }
    }
    std::string filled = yue2_score_fill_header(abc);
    printf("{\"problem\":%s,\"filled\":%s,\"filled_problem\":%s}\n", json(yue2_score_problem(abc)).c_str(),
           json(filled).c_str(), json(yue2_score_problem(filled)).c_str());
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
    std::string line, block;
    while (std::getline(in, line)) {
        if (line == "@@@@") {
            emit(block);
            block.clear();
        } else {
            block += line + "\n";
        }
    }
    return 0;
}
