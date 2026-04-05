package com.lifecuration.infra.persistence

import com.lifecuration.application.model.Place
import com.lifecuration.application.port.PlaceRepositoryPort
import org.springframework.stereotype.Component

@Component
class PlaceRepositoryAdapter(
    private val placeJdbcRepository: PlaceJdbcRepository,
) : PlaceRepositoryPort {

    override fun save(place: Place): Place {
        val saved = placeJdbcRepository.save(PlaceEntity.from(place))
        return saved.toDomain()
    }
}
