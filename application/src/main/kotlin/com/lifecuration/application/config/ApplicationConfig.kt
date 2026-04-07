package com.lifecuration.application.config

import com.lifecuration.business.port.PlaceRepositoryPort
import com.lifecuration.business.port.UserPlanRepositoryPort
import com.lifecuration.business.port.YoutubeAnalyzerPort
import com.lifecuration.business.service.PlaceService
import com.lifecuration.business.usecase.AnalyzePlaceUseCase
import com.lifecuration.business.usecase.DeletePlaceUseCase
import com.lifecuration.business.usecase.GetPlacesUseCase
import com.lifecuration.business.usecase.SavePlaceUseCase
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.web.client.RestTemplate

@Configuration
class ApplicationConfig {

    @Bean
    fun restTemplate(): RestTemplate = RestTemplate()

    @Bean
    fun placeService(
        youtubeAnalyzerPort: YoutubeAnalyzerPort,
        placeRepositoryPort: PlaceRepositoryPort,
        userPlanRepositoryPort: UserPlanRepositoryPort,
    ): PlaceService = PlaceService(youtubeAnalyzerPort, placeRepositoryPort, userPlanRepositoryPort)

    @Bean
    fun analyzePlaceUseCase(placeService: PlaceService): AnalyzePlaceUseCase = placeService

    @Bean
    fun savePlaceUseCase(placeService: PlaceService): SavePlaceUseCase = placeService

    @Bean
    fun getPlacesUseCase(placeService: PlaceService): GetPlacesUseCase = placeService

    @Bean
    fun deletePlaceUseCase(placeService: PlaceService): DeletePlaceUseCase = placeService
}
