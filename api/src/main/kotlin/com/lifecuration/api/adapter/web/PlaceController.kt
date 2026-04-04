package com.lifecuration.api.adapter.web

import com.lifecuration.application.model.Place
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

@RestController
@RequestMapping("/api/places")
class PlaceController(
    private val analyzePlaceUseCase: AnalyzePlaceUseCase,
) {
    @PostMapping("/analyze")
    fun analyze(@RequestBody request: AnalyzeRequest): ResponseEntity<List<Place>> {
        val results = analyzePlaceUseCase.analyze(request.youtubeUrl)
        return ResponseEntity.ok(results)
    }
}

data class AnalyzeRequest(val youtubeUrl: String)
