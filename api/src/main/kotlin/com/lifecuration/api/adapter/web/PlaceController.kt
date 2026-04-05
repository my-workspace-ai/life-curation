package com.lifecuration.api.adapter.web

import com.lifecuration.application.model.Place
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import com.lifecuration.application.usecase.SavePlaceUseCase
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

@RestController
@RequestMapping("/api/places")
class PlaceController(
    private val analyzePlaceUseCase: AnalyzePlaceUseCase,
    private val savePlaceUseCase: SavePlaceUseCase,
) {
    @PostMapping("/analyze")
    fun analyze(@RequestBody request: AnalyzeRequest): ResponseEntity<List<Place>> {
        val results = analyzePlaceUseCase.analyze(request.youtubeUrl)
        return ResponseEntity.ok(results)
    }

    @PostMapping
    fun save(@RequestBody request: SaveRequest): ResponseEntity<List<Place>> {
        val saved = savePlaceUseCase.save(request.places)
        return ResponseEntity.ok(saved)
    }
}

data class AnalyzeRequest(val youtubeUrl: String)
data class SaveRequest(val places: List<Place>)
