#!/bin/bash -xe
# Absolute path to this script. /home/user/bin/foo.sh
SCRIPT=$(readlink -f "$0")
# Absolute path this script is in. /home/user/bin
SCRIPTPATH=$(dirname "$SCRIPT")
export SCRIPTPATH
export GOPATH=$HOME/go
export PATH=$PATH:$GOROOT/bin:$GOPATH/bin
export SEC_ACTION_DEBUG=$SEC_ACTION_DEBUG
ASSIGNEES=$(echo "$ASSIGNEES" | sed 's|[^ ]\+|@&|g' | tr -s '\n' ' ')
export ASSIGNEES

# OPENAI_API_KEY must reach only the triage filter, never the scanner
# runner children (opengrep, pip-audit, ...) spawned below; the gateway
# redirect (OPENAI_BASE_URL) belongs to the filter alone as well.
TRIAGE_KEY="${OPENAI_API_KEY:-}"
TRIAGE_BASE_URL="${OPENAI_BASE_URL:-}"
unset OPENAI_API_KEY
unset OPENAI_BASE_URL

RUNNERS="safesvg opengrep sveltegrep npm-audit pip-audit" # disabled: tfsec brakeman

if [ -n "${GITHUB_BASE_REF+set}" ]; then
    for runner in $RUNNERS; do
        reviewdog -reporter=local -runners="$runner" -conf="$SCRIPTPATH/reviewdog/reviewdog.yml" -diff="git diff -U0 origin/$GITHUB_BASE_REF" >"$runner.log" 2>>reviewdog.log || true
        grep -H "" "reviewdog.$runner.stderr.log" >>reviewdog.fail.log || true
        if [[ ${SEC_ACTION_DEBUG:-false} == 'true' ]]; then
            # || true: grep exit 1 just means empty file, not an error
            grep -H "" "reviewdog.$runner.stderr.log" || true
        fi
    done

    for runner in $RUNNERS; do
        # agentic FP triage: drop suppressed findings, annotate others (fail-open)
        OPENAI_API_KEY="$TRIAGE_KEY" OPENAI_BASE_URL="$TRIAGE_BASE_URL" "$SCRIPTPATH/reviewdog/triage-filter.sh" "$runner" "$runner.log" --workspace "${GITHUB_WORKSPACE:-$PWD}" || true
        "$SCRIPTPATH/reviewdog/post-findings.sh" "$runner"
        grep -H "" "$runner.log" >>reviewdog.log || true
        echo -n "$runner: "
        echo "${runner//-/_}_count=$(grep -c "^" "$runner.log")" >>"$GITHUB_OUTPUT" || true
        if [[ ${SEC_ACTION_DEBUG:-false} == 'true' ]]; then
            # || true: grep exit 1 just means empty file, not an error
            grep -H "" "$runner.log" || true
        fi
    done

else
    git ls-files | tr '\n' '\0' >"$SCRIPTPATH/all_changed_files.txt"
    reviewdog \
        -runners="$(echo "$RUNNERS" | tr ' ' ',')" \
        -conf="$SCRIPTPATH/reviewdog/reviewdog.yml" \
        -filter-mode=nofilter \
        -reporter=local \
        -tee |
        sed 's/<br><br>Cc @brave\/sec-team[ ]*//' |
        tee reviewdog.log
    # TODO: in the future send reviewdog.log to a database and just print out errors with
    # [[ ${SEC_ACTION_DEBUG:-false} == 'true' ]] && somethingsomething
    # TODO: fix brakeman on full-scan
    grep -H "" reviewdog.*.stderr.log | grep -v "reviewdog.brakeman.stderr.log:" >>reviewdog.fail.log || true
    for runner in $RUNNERS; do
        echo "${runner//-/_}_count=$(grep -c ": \[${runner}\] .*$" reviewdog.log)" >>"$GITHUB_OUTPUT" || true
    done
fi

grep 'failed with zero findings: The command itself failed' reviewdog.log >>reviewdog.fail.log || true

echo "findings=$(grep -c '^[A-Z]:[^:]*:' reviewdog.log)" >>"$GITHUB_OUTPUT"

sed -i '/^$/d' reviewdog.log reviewdog.fail.log
find reviewdog.log -type f -empty -delete
find reviewdog.fail.log -type f -empty -delete
