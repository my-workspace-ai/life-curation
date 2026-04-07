package com.lifecuration.application.adapter.web

import com.lifecuration.business.exception.PlanLimitExceededException
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.RestControllerAdvice

@RestControllerAdvice
class GlobalExceptionHandler {

    @ExceptionHandler(PlanLimitExceededException::class)
    fun handlePlanLimit(e: PlanLimitExceededException): ResponseEntity<ErrorResponse> =
        ResponseEntity.status(403).body(ErrorResponse(e.message ?: "저장 한도를 초과했습니다."))

    @ExceptionHandler(NoSuchElementException::class)
    fun handleNotFound(e: NoSuchElementException): ResponseEntity<ErrorResponse> =
        ResponseEntity.status(404).body(ErrorResponse(e.message ?: "리소스를 찾을 수 없습니다."))

    @ExceptionHandler(RuntimeException::class)
    fun handleRuntime(e: RuntimeException): ResponseEntity<ErrorResponse> =
        ResponseEntity.status(500).body(ErrorResponse(e.message ?: "서버 오류가 발생했습니다."))
}

data class ErrorResponse(val message: String)
