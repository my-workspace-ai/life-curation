package com.lifecuration.application.exception

class PlanLimitExceededException(
    message: String = "저장 한도를 초과했습니다. 프리미엄으로 업그레이드하세요.",
) : RuntimeException(message)
