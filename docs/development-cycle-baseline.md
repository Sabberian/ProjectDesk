# Observed review-to-delivery baseline

This is the actual completed P1 revision-2 review used for the 3.0.8 release,
measured from persisted ProjectDesk job records, native Codex session events and
the verified installation receipt. It is not a synthetic workload or a controlled
before/after comparison.

| Measure | Code review | Requirements review |
| --- | ---: | ---: |
| Job creation to accepted Codex turn | 3.825 s | 9.377 s |
| Active turn, including model and tools | 152.104 s | 183.307 s |
| Model response usage records | 12 | 13 |
| First request input tokens | 27,515 | 27,205 |
| Largest request input tokens | 81,987 | 86,436 |
| Cumulative input tokens | 701,073 | 757,099 |
| Cached input tokens, included above | 636,160 | 687,872 |
| Output tokens | 5,471 | 5,739 |
| Serialized tool response characters | 172,087 | 183,507 |

Both roles passed and closed their own earlier findings. The elapsed window from
review job creation to verified 3.0.8 installation was 13m05.530s; installation
itself took 2m44.922s. Reviews overlapped, so their durations must not be added as
the elapsed review phase. Historical build/test/package/wait timestamps cannot be
independently attributed for this cycle and remain unknown.

Startup includes queue admission and connection initialization; the old records
do not separate them. Active turn time includes tools and model time. Cumulative
input counts include repeated context, so 701k or 757k is not the size of one
context window. Cached input is not additional input and reasoning output must
not be added to output again. These counters do not establish monetary cost.

The large tool responses are evidence of context growth, but do not by themselves
identify every cause or quantify the benefit of a change. The next policy asks
agents to read targeted fragments, cap ordinary tool output around 2,000 tokens,
retain full logs in permitted artifacts and report failures explicitly. This is
guidance, not a hard context ceiling; savings require a comparable later run.
