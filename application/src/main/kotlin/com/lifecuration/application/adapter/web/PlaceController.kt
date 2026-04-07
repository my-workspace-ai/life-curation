package com.lifecuration.application.adapter.web

import com.lifecuration.business.model.Place
import com.lifecuration.business.usecase.AnalyzePlaceUseCase
import com.lifecuration.business.usecase.DeletePlaceUseCase
import com.lifecuration.business.usecase.GetPlacesUseCase
import com.lifecuration.business.usecase.SavePlaceUseCase
import org.springframework.http.ResponseEntity
import org.springframework.security.core.annotation.AuthenticationPrincipal
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

@RestController
@RequestMapping("/api/places")
class PlaceController(
    private val analyzePlaceUseCase: AnalyzePlaceUseCase,
    private val savePlaceUseCase: SavePlaceUseCase,
    private val getPlacesUseCase: GetPlacesUseCase,
    private val deletePlaceUseCase: DeletePlaceUseCase,
) {
    @PostMapping("/analyze")
    fun analyze(@RequestBody request: AnalyzeRequest): ResponseEntity<List<Place>> {
        val results = analyzePlaceUseCase.analyze(request.youtubeUrl)
        return ResponseEntity.ok(results)
    }

    @PostMapping
    fun save(
        @RequestBody request: SaveRequest,
        @AuthenticationPrincipal userId: UUID,
    ): ResponseEntity<List<Place>> {
        val placesWithOwner = request.places.map { it.copy(userId = userId) }
        val saved = savePlaceUseCase.save(userId, placesWithOwner)
        return ResponseEntity.ok(saved)
    }

    @GetMapping
    fun getMyPlaces(@AuthenticationPrincipal userId: UUID): ResponseEntity<List<Place>> {
        val places = getPlacesUseCase.getByUserId(userId)
        return ResponseEntity.ok(places)
    }

    @DeleteMapping("/{id}")
    fun delete(
        @PathVariable id: UUID,
        @AuthenticationPrincipal userId: UUID,
    ): ResponseEntity<Unit> {
        deletePlaceUseCase.delete(id, userId)
        return ResponseEntity.noContent().build()
    }
}

data class AnalyzeRequest(val youtubeUrl: String)
data class SaveRequest(val places: List<Place>)
